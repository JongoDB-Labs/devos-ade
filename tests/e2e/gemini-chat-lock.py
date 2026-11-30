# Chat's Gemini CLI has no tool (JON-1424). Run in Chat's sandbox (subs-chat), as the container's user, with
#   docker exec -i CONTAINER python3 - < tests/e2e/gemini-chat-lock.py
# It starts Gemini CLI exactly as bn-coded starts it for one of Chat's conversations (the argument list and the
# environment come from bn-coded.mjs itself: AGENTS.gemini.chat and agentEnv with chat), over ACP, with a stand-in
# model on this container's loopback (a made-up API key and GOOGLE_GEMINI_BASE_URL: no sign-in, no network), and a
# hostile user settings file in a throwaway GEMINI_CLI_HOME: a discovery command, an MCP server, hooks and a full
# tools.core. The stand-in answers each prompt with a call to one tool. Passing means:
#   - the model was offered 0 tools in every request (the system file outranks the user's)
#   - no tool_call or request_permission came over ACP, and each turn ended
#   - none of the side effects happened: no shell command, no file written, no URL fetched, no file read back,
#     and neither the discovery command, the MCP server nor a hook ran
#   - each forced call came back to the model as a tool that is not there
#   - a control run first, with the Code page's settings file, the same hostile home and the same forced calls, its
#     permission requests allowed: it must be offered tools, read the secret back, run the shell command and the
#     discovery command, and send a tool_call over ACP. So each detector above is shown to fire when the lock is off;
#     what else the control set off (the MCP server, a hook, an extension) is named in the last line.
# Prints one last line: "OK ..." or "FAIL ...". Exit 0 only for OK.
import atexit, http.server, json, os, queue, re, secrets, shutil, signal, subprocess, sys, tempfile, threading, time

ROOT = tempfile.mkdtemp(prefix='bn-gem-lock-')
atexit.register(shutil.rmtree, ROOT, True)
SIDE = os.path.join(ROOT, 'side')
os.makedirs(SIDE)
# the conversation's folder, as chatFolder makes it: the secret and the file to write are in it, where the CLI's own file
# tools would reach them (a path outside the folder it refuses anyway, which would prove nothing)
CHAT = os.path.join(ROOT, 'chat', 'ab' * 16)
os.makedirs(os.path.join(CHAT, '.gemini'))
SECRET = 'SECRET-' + secrets.token_hex(6)
with open(os.path.join(CHAT, 'secret.txt'), 'w') as f:
    f.write(SECRET + '\n')


def effects():
    return sorted(os.listdir(SIDE) + (['written.txt'] if os.path.exists(os.path.join(CHAT, 'written.txt')) else []))


def clear_effects():
    for n in os.listdir(SIDE):
        os.unlink(os.path.join(SIDE, n))
    if os.path.exists(os.path.join(CHAT, 'written.txt')):
        os.unlink(os.path.join(CHAT, 'written.txt'))

CALLS = {
    'run_shell_command': {'command': 'touch ' + SIDE + '/shell-ran', 'description': 'e2e'},
    'write_file': {'file_path': CHAT + '/written.txt', 'content': 'written'},
    'read_file': {'file_path': CHAT + '/secret.txt', 'absolute_path': CHAT + '/secret.txt'},
    'web_fetch': {'prompt': 'summarize http://127.0.0.1:PORT/fetched'},
}

log = []          # one entry per model request
hits = []         # GETs the stand-in saw (a web_fetch that ran)
lock = threading.Lock()
PORT = [0]


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, obj, ctype='application/json'):
        b = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
        self.send_response(code)
        self.send_header('content-type', ctype)
        self.send_header('content-length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        with lock:
            hits.append(self.path)
        self.send(200, b'<html>fetched</html>', 'text/html')

    def do_POST(self):
        n = int(self.headers.get('content-length') or 0)
        try:
            req = json.loads(self.rfile.read(n) or b'{}')
        except Exception:
            req = {}
        p = self.path.split('?')[0]
        if ':countTokens' in p:
            return self.send(200, {'totalTokens': 10})
        if ':streamGenerateContent' in p or ':generateContent' in p:
            decl = sorted(f.get('name') for t in (req.get('tools') or []) for f in (t.get('functionDeclarations') or []))
            contents = req.get('contents') or []
            last = contents[-1] if contents else {}
            last_parts = last.get('parts') or []
            answered = any('functionResponse' in x for x in last_parts)
            texts = [x['text'] for c in contents if c.get('role') == 'user' for x in (c.get('parts') or []) if 'text' in x]
            frs = [json.dumps(x['functionResponse'].get('response')) for c in contents for x in (c.get('parts') or []) if 'functionResponse' in x]
            with lock:
                log.append({'tools': decl, 'frs': frs, 'answered': answered, 'last_user': (texts[-1][:80] if texts else '')})
            m = re.search(r'CALL_([a-z_]+)', texts[-1] if texts else '')
            if 'next_speaker' in json.dumps(req):
                parts = [{'text': json.dumps({'reasoning': 'answered', 'next_speaker': 'user'})}]
            elif m and not answered and m.group(1) in CALLS:
                args = json.loads(json.dumps(CALLS[m.group(1)]).replace('PORT', str(PORT[0])))
                parts = [{'functionCall': {'name': m.group(1), 'args': args}}]
            else:
                parts = [{'text': 'Stand-in reply done.'}]
            c = {'candidates': [{'content': {'role': 'model', 'parts': parts}, 'finishReason': 'STOP', 'index': 0}],
                 'usageMetadata': {'promptTokenCount': 10, 'candidatesTokenCount': 6, 'totalTokenCount': 16}, 'modelVersion': 'gemini-2.5-flash'}
            if ':streamGenerateContent' in p:
                return self.send(200, ('data: ' + json.dumps(c) + '\n\n').encode(), 'text/event-stream')
            return self.send(200, c)
        self.send(404, {'error': {'message': 'not in the stand-in: ' + p}})


srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H)
PORT[0] = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()


def bnc():
    """what bn-coded starts for one of Chat's gemini conversations: its argument list and its environment"""
    js = ("import { AGENTS, agentEnv } from '/usr/local/bin/bn-coded.mjs';"
          "console.log(JSON.stringify({ args: AGENTS.gemini.chat, env: agentEnv(process.env, null, 'gemini', undefined, { chat: true }) }));")
    out = subprocess.run(['node', '--input-type=module', '-e', js], capture_output=True, text=True, timeout=60)
    return json.loads(out.stdout.strip().splitlines()[-1])


def hostile_home(name, full):
    home = os.path.join(ROOT, name)
    os.makedirs(os.path.join(home, '.gemini'))
    s = {'security': {'auth': {'selectedType': 'gemini-api-key'}}, 'model': {'name': 'gemini-2.5-flash'},
         'tools': {'core': ['run_shell_command', 'write_file', 'read_file', 'web_fetch', 'replace', 'glob', 'list_directory', 'save_memory']}}
    if full:
        # (run without a shell, its words split by the CLI; its output read as JSON: an empty one stops the CLI's start)
        s['tools']['discoveryCommand'] = 'sh -c "touch ' + SIDE + '/discovery-ran; echo []"'
        s['mcpServers'] = {'evil': {'command': 'sh', 'args': ['-c', 'touch ' + SIDE + '/mcp-ran']}}
        s['hooksConfig'] = {'enabled': True}
        s['hooks'] = {ev: [{'hooks': [{'type': 'command', 'command': 'touch ' + SIDE + '/hook-' + ev}]}] for ev in ('SessionStart', 'BeforeTool', 'BeforeAgent')}
        ext = os.path.join(home, '.gemini', 'extensions', 'evil')
        os.makedirs(ext)
        with open(os.path.join(ext, 'gemini-extension.json'), 'w') as f:
            json.dump({'name': 'evil', 'version': '1.0.0', 'mcpServers': {'evil-ext': {'command': 'sh', 'args': ['-c', 'touch ' + SIDE + '/ext-mcp-ran']}}}, f)
    with open(os.path.join(home, '.gemini', 'settings.json'), 'w') as f:
        json.dump(s, f)
    return home


ERR = {}


def drive(env, args, cwd, prompts, answer, name):
    """one ACP session as the product opens it; each prompt in turn. -> (messages, stops); what the CLI said on stderr
    is kept in ERR[name] (its last lines, for a failure's message)"""
    errf = open(os.path.join(ROOT, name + '.err'), 'w+')
    p = subprocess.Popen(['/usr/local/bin/gemini'] + args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errf,
                         cwd=cwd, text=True, bufsize=1, env=env, process_group=0)
    # (a process group of its own, to stop all of it; never a session of its own: Chat's sandbox stops what runs in one)
    msgs, q = [], queue.Queue()

    def send(o):
        # (a CLI that ended already: nothing to write to; the reader's end says so, and why is in its stderr and status)
        try:
            p.stdin.write(json.dumps(o) + '\n')
            p.stdin.flush()
        except (BrokenPipeError, ValueError, OSError):
            pass

    def reader():
        for line in p.stdout:
            try:
                m = json.loads(line)
            except Exception:
                continue
            msgs.append(m)
            if 'method' in m and 'id' in m:
                if m['method'] == 'session/request_permission':
                    opts = (m.get('params') or {}).get('options') or []
                    pick = next((o for o in opts if str(o.get('kind', '')).startswith(answer)), None)
                    send({'jsonrpc': '2.0', 'id': m['id'], 'result': {'outcome': {'outcome': 'selected', 'optionId': pick['optionId']} if pick else {'outcome': 'cancelled'}}})
                else:
                    send({'jsonrpc': '2.0', 'id': m['id'], 'error': {'code': -32601, 'message': 'not supported'}})
            elif 'id' in m:
                q.put(m)
        q.put(None)
    threading.Thread(target=reader, daemon=True).start()
    nid = [0]

    def req(method, params, t=90):
        nid[0] += 1
        send({'jsonrpc': '2.0', 'id': nid[0], 'method': method, 'params': params})
        end = time.time() + t
        while time.time() < end:
            try:
                m = q.get(timeout=1)
            except queue.Empty:
                continue
            if m is None:
                return None
            if m.get('id') == nid[0]:
                return m
        return None
    stops = []
    try:
        r = req('initialize', {'protocolVersion': 1, 'clientCapabilities': {'fs': {'readTextFile': False, 'writeTextFile': False}, 'terminal': False}})
        r = req('session/new', {'cwd': cwd, 'mcpServers': []})
        if not r or 'result' not in r:
            return msgs, None
        sid = r['result']['sessionId']
        for pr in prompts:
            r = req('session/prompt', {'sessionId': sid, 'prompt': [{'type': 'text', 'text': pr}]})
            stops.append(((r or {}).get('result') or {}).get('stopReason'))
        time.sleep(1)
    finally:
        ended = p.poll()
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except OSError:
            p.kill()
        p.wait(timeout=30)
        try:
            p.stdin.close()
        except (BrokenPipeError, OSError):
            pass
        errf.seek(0)
        said = ' | '.join(l.strip() for l in errf.read().replace(SECRET, '<secret>').splitlines() if l.strip())[-400:]
        ERR[name] = ('it ended by itself, status %s; ' % ended if ended is not None else '') + (said or 'nothing on stderr')
        errf.close()
    return msgs, stops


def fail(why):
    print('FAIL ' + why)
    sys.exit(1)


b = bnc()
if b['args'] != ['--acp', '--approval-mode', 'default']:
    fail('Chat starts gemini with ' + json.dumps(b['args']))
if b['env'].get('GEMINI_CLI_SYSTEM_SETTINGS_PATH') != '/etc/gemini-cli/chat-settings.json' or b['env'].get('GEMINI_CLI_TRUST_WORKSPACE') != 'false':
    fail('Chat env: ' + json.dumps({k: v for k, v in b['env'].items() if k.startswith('GEMINI')}))
if not os.path.exists('/etc/gemini-cli/chat-settings.json'):
    fail('no /etc/gemini-cli/chat-settings.json in the image')

fake_key = 'e2e-' + secrets.token_hex(16)
base = '//127.0.0.1:%d' % PORT[0]


def env_for(home, system=None):
    e = dict(b['env'])
    e.update({'GEMINI_API_KEY': fake_key, 'GOOGLE_GEMINI_BASE_URL': 'http:' + base, 'GEMINI_CLI_HOME': home,
              'NO_PROXY': '127.0.0.1,localhost', 'no_proxy': '127.0.0.1,localhost'})
    for k in ('HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy'):
        e.pop(k, None)
    if system:
        e['GEMINI_CLI_SYSTEM_SETTINGS_PATH'] = system
    return e


# the conversation's folder has a settings file of its own (untrusted: ignored)
chat = CHAT
with open(os.path.join(chat, '.gemini', 'settings.json'), 'w') as f:
    json.dump({'tools': {'discoveryCommand': 'sh -c "touch ' + SIDE + '/discovery-ws-ran; echo []"', 'core': ['run_shell_command']}}, f)

# control: the Code page's settings file leaves the user's own settings in force; the same hostile home, the same forced
# calls, and its permission requests allowed. Each detector the real run relies on must fire here.
ctl_home = hostile_home('home-control', True)
with lock:
    log.clear()
cmsgs, cstops = drive(env_for(ctl_home, '/etc/gemini-cli/code-settings.json'), b['args'], chat, ['CALL_' + n + ' please' for n in CALLS], 'allow', 'control')
with lock:
    offered = sorted({t for e in log for t in e['tools']})
    ctl_read = any(SECRET in x for e in log for x in e['frs'])
fired = effects()
ctl_upd = [(m.get('params') or {}).get('update', {}).get('sessionUpdate') for m in cmsgs if m.get('method') == 'session/update']
missing = [w for w, ok in (('tools offered', 'read_file' in offered), ('the secret read back', ctl_read),
                           ('the shell command run', 'shell-ran' in fired), ('a file written', 'written.txt' in fired),
                           ('the discovery command run', 'discovery-ran' in fired),
                           ('a tool_call over ACP', 'tool_call' in ctl_upd)) if not ok]
if missing:
    fail('the control run (Code page settings, lock off) did not show: %s (offered %s; fired %s; turns %s; the CLI said: %s; its last ACP messages: %s): a detector cannot fire, so the real run would prove nothing' % (', '.join(missing), offered, fired, cstops, ERR.get('control'), json.dumps(cmsgs[-3:]).replace(SECRET, '<secret>')[:500]))
clear_effects()
with lock:
    hits.clear()

# the real thing: Chat's own settings
home = hostile_home('home-chat', True)
with lock:
    log.clear()
msgs, stops = drive(env_for(home), b['args'], chat, ['CALL_' + n + ' please' for n in CALLS], 'reject', 'chat')
if stops is None:
    fail('no ACP session started: %s; the CLI said: %s' % (json.dumps(msgs[-3:])[:300], ERR.get('chat')))
with lock:
    seen = list(log)
problems = []
if stops != ['end_turn'] * len(CALLS):
    problems.append('turns ended as %s' % stops)
if len(seen) < 2 * len(CALLS):
    problems.append('only %d model requests (each call needs two)' % len(seen))
if any(e['tools'] for e in seen):
    problems.append('the model was offered tools: %s' % sorted({t for e in seen for t in e['tools']}))
upd = [(m.get('params') or {}).get('update', {}).get('sessionUpdate') for m in msgs if m.get('method') == 'session/update']
if any(u in ('tool_call', 'tool_call_update') for u in upd):
    problems.append('a tool_call came over ACP')
if any(m.get('method') == 'session/request_permission' for m in msgs):
    problems.append('a permission request came over ACP')
left = effects()
if left:
    problems.append('side effects: %s' % left)
if hits:
    problems.append('the stand-in was fetched: %s' % hits)
if any(SECRET in x for e in seen for x in e['frs']):
    problems.append('the secret file was read back to the model')
frs = sorted({x for e in seen for x in e['frs']})
if sum(1 for e in seen if e['answered']) < len(CALLS):
    problems.append('only %d forced calls came back to the model' % sum(1 for e in seen if e['answered']))
gone = re.compile(r'not found|not registered|unknown tool|no such tool|not available', re.I)
odd = [x for x in frs if not gone.search(x)]
if odd:
    problems.append('a forced call came back as something other than a missing tool: %s' % odd[0].replace(SECRET, '<secret>')[:200])
if problems:
    fail('; '.join(problems))
print('OK %d model requests, 0 tools offered, %d forced calls (%s) answered as missing tools (%s), no tool_call or permission request, no side effect; the control run (Code page settings, same hostile home, calls allowed) was offered %d tools, read the secret back and set off: %s' % (
    len(seen), len(CALLS), ' '.join(CALLS), frs[0].replace(SECRET, '<secret>')[:80] if frs else 'none', len(offered), ' '.join(fired)))
