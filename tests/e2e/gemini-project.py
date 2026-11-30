# Settings › Gemini Code Assist project reaches Gemini CLI (JON-1663). Run in the Terminal's container (MODE code: the Code
# page's sessions and the Terminal's shells) or in Chat's sandbox (MODE chat), as the container's user, after
# ./stack config set GEMINI_CODE_ASSIST_PROJECT PROJECT, with
#   docker exec -i -e E2E_PROJECT=PROJECT CONTAINER python3 - MODE < tests/e2e/gemini-project.py
# It starts Gemini CLI exactly as bn-coded starts it (the argument list and the environment come from bn-coded.mjs itself:
# AGENTS.gemini.code or .chat, and agentEnv), through the launcher the product uses (/usr/local/bin/gemini, which reads
# /etc/bn-runtime/gemini-project, the file ./stack wrote) over ACP, signed in with a made-up access token
# (GOOGLE_GENAI_USE_GCA and GOOGLE_CLOUD_ACCESS_TOKEN: no sign-in, no Google account) and talking to a stand-in Code Assist
# server on this container's loopback (CODE_ASSIST_ENDPOINT, which Gemini CLI 0.65.0 reads at each request: the same
# loadCodeAssist, onboardUser and generateContent calls it makes to cloudcode-pa.googleapis.com). Gemini CLI puts the
# project in the loadCodeAssist body (cloudaicompanionProject, metadata.duetProject) and in each generateContent body
# (project); the stand-in writes down what it received. Passing means:
#   - control: with no project file (BN_RUNTIME_SRC pointing at nothing) and no GOOGLE_CLOUD_PROJECT, loadCodeAssist carries
#     no project, so the detector can tell the two apart
#   - the real run, with the project file ./stack wrote (bn-coded's environment never holds a project of its own):
#     loadCodeAssist carries PROJECT, and so does a generateContent
#   - mode code only: the Terminal's own way, the launcher run as a shell runs it (`gemini -p ...` with the container's
#     environment): PROJECT too; and with a different GOOGLE_CLOUD_PROJECT exported in that shell, the exported one (the
#     setting is the default: a person's own export stays)
# Prints one last line: "OK ..." or "FAIL ...". Exit 0 only for OK.
import atexit, http.server, json, os, queue, secrets, shutil, signal, subprocess, sys, tempfile, threading, time

MODE = sys.argv[1] if len(sys.argv) > 1 else 'code'
PROJECT = os.environ.get('E2E_PROJECT', '')
STRAY = 'stray-shell-project'
ROOT = tempfile.mkdtemp(prefix='bn-gem-proj-')
atexit.register(shutil.rmtree, ROOT, True)
FOLDER = os.path.join(ROOT, 'folder')
os.makedirs(FOLDER)

log = []          # one entry per request the stand-in got: (method name, the project it carried, how)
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
        self.send(404, {'error': {'code': 404, 'message': 'not in the stand-in', 'status': 'NOT_FOUND'}})

    def do_POST(self):
        n = int(self.headers.get('content-length') or 0)
        try:
            req = json.loads(self.rfile.read(n) or b'{}')
        except Exception:
            req = {}
        method = self.path.split('?')[0].rsplit(':', 1)[-1]
        proj = req.get('cloudaicompanionProject') or req.get('project')
        duet = (req.get('metadata') or {}).get('duetProject')
        with lock:
            log.append({'method': method, 'project': proj, 'duet': duet})
        if method == 'loadCodeAssist':
            r = {'currentTier': {'id': 'standard-tier', 'name': 'Gemini Code Assist Standard', 'hasOnboardedPreviously': True}}
            if proj:
                r['cloudaicompanionProject'] = proj
            return self.send(200, r)
        if method == 'onboardUser':
            return self.send(200, {'done': True, 'response': {'cloudaicompanionProject': {'id': proj or 'none'}}})
        if method == 'countTokens':
            return self.send(200, {'totalTokens': 10})
        if method in ('generateContent', 'streamGenerateContent'):
            c = {'candidates': [{'content': {'role': 'model', 'parts': [{'text': 'Stand-in reply done.'}]}, 'finishReason': 'STOP', 'index': 0}],
                 'usageMetadata': {'promptTokenCount': 10, 'candidatesTokenCount': 6, 'totalTokenCount': 16}, 'modelVersion': 'gemini-2.5-flash'}
            if 'next_speaker' in json.dumps(req):
                c['candidates'][0]['content']['parts'] = [{'text': json.dumps({'reasoning': 'answered', 'next_speaker': 'user'})}]
            body = {'response': c, 'traceId': 'e2e'}
            if method == 'streamGenerateContent':
                return self.send(200, ('data: ' + json.dumps(body) + '\n\n').encode(), 'text/event-stream')
            return self.send(200, body)
        self.send(200, {})


srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H)
PORT[0] = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()


def fail(why):
    print('FAIL ' + why)
    sys.exit(1)


def bnc():
    """what bn-coded starts for a gemini session: its argument list and its environment"""
    opt = '{ chat: true }' if MODE == 'chat' else '{ code: true }'
    js = ("import { AGENTS, agentEnv } from '/usr/local/bin/bn-coded.mjs';"
          "console.log(JSON.stringify({ args: AGENTS.gemini.%s, env: agentEnv(process.env, null, 'gemini', undefined, %s) }));" % ('chat' if MODE == 'chat' else 'code', opt))
    out = subprocess.run(['node', '--input-type=module', '-e', js], capture_output=True, text=True, timeout=60)
    return json.loads(out.stdout.strip().splitlines()[-1])


def make_home(name):
    home = os.path.join(ROOT, name)
    os.makedirs(os.path.join(home, '.gemini'))
    with open(os.path.join(home, '.gemini', 'settings.json'), 'w') as f:
        json.dump({'security': {'auth': {'selectedType': 'oauth-personal'}}, 'model': {'name': 'gemini-2.5-flash'}}, f)
    return home


def env_for(base, home, with_file, stray):
    e = dict(base)
    e.update({'GOOGLE_GENAI_USE_GCA': 'true', 'GOOGLE_CLOUD_ACCESS_TOKEN': 'e2e-' + secrets.token_hex(12),
              'CODE_ASSIST_ENDPOINT': 'http://127.0.0.1:%d' % PORT[0], 'GEMINI_CLI_HOME': home,
              'NO_PROXY': '127.0.0.1,localhost', 'no_proxy': '127.0.0.1,localhost'})
    for k in ('HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT_ID', 'GEMINI_API_KEY'):
        e.pop(k, None)
    if stray:
        e['GOOGLE_CLOUD_PROJECT'] = stray
    if not with_file:
        e['BN_RUNTIME_SRC'] = '/nonexistent'   # (the launcher's folder, moved: no file there)
    else:
        e.pop('BN_RUNTIME_SRC', None)
    return e


def stderr_tail(f):
    f.seek(0)
    return ' | '.join(l.strip() for l in f.read().splitlines() if l.strip())[-400:]


def drive_acp(env, args, cwd, name):
    """one ACP session as the product opens it, one prompt. -> the CLI's last words on stderr"""
    errf = open(os.path.join(ROOT, name + '.err'), 'w+')
    # (a process group of its own, to stop all of it; never a session of its own: Chat's sandbox stops what runs in one)
    p = subprocess.Popen(['/usr/local/bin/gemini'] + args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errf, cwd=cwd,
                         text=True, bufsize=1, env=env, process_group=0)
    q = queue.Queue()

    def send(o):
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
            if 'method' in m and 'id' in m:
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
    try:
        req('initialize', {'protocolVersion': 1, 'clientCapabilities': {'fs': {'readTextFile': False, 'writeTextFile': False}, 'terminal': False}})
        r = req('session/new', {'cwd': cwd, 'mcpServers': []})
        if r and 'result' in r:
            req('session/prompt', {'sessionId': r['result']['sessionId'], 'prompt': [{'type': 'text', 'text': 'say hello'}]})
        time.sleep(1)
    finally:
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except OSError:
            p.kill()
        p.wait(timeout=30)
        try:
            p.stdin.close()
        except (BrokenPipeError, OSError):
            pass
        said = stderr_tail(errf)
        errf.close()
    return said or 'nothing on stderr'


def run_shell_way(env, cwd, name):
    """the Terminal's way: the launcher run by a person, a prompt on its command line, the container's own environment"""
    errf = open(os.path.join(ROOT, name + '.err'), 'w+')
    try:
        subprocess.run(['/usr/local/bin/gemini', '-p', 'say hello'], cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=errf, timeout=90, process_group=0)
    except subprocess.TimeoutExpired:
        pass
    said = stderr_tail(errf)
    errf.close()
    return said or 'nothing on stderr'


def seen(method=None):
    with lock:
        return [e for e in log if method is None or e['method'] == method]


if not PROJECT:
    fail('E2E_PROJECT is not set: the project ./stack config set wrote')
if not os.path.exists('/etc/bn-runtime/gemini-project'):
    fail('no /etc/bn-runtime/gemini-project in this container: the setting did not reach the runtime folder (or the container has no such mount)')
with open('/etc/bn-runtime/gemini-project') as f:
    on_disk = f.read().strip()
if on_disk != PROJECT:
    fail('the runtime file says %r, the setting is %r' % (on_disk, PROJECT))

b = bnc()
if MODE == 'chat' and b['env'].get('GEMINI_CLI_SYSTEM_SETTINGS_PATH') != '/etc/gemini-cli/chat-settings.json':
    fail('Chat env: ' + json.dumps({k: v for k, v in b['env'].items() if k.startswith('GEMINI')}))
if MODE == 'code' and b['env'].get('GEMINI_CLI_SYSTEM_SETTINGS_PATH') != '/etc/gemini-cli/code-settings.json':
    fail('Code env: ' + json.dumps({k: v for k, v in b['env'].items() if k.startswith('GEMINI')}))

# control: no project file for the launcher, none in the environment
with lock:
    log.clear()
ctl_said = drive_acp(env_for(b['env'], make_home('home-control'), False, None), b['args'], FOLDER, 'control')
ctl = seen('loadCodeAssist')
if not ctl:
    fail('the control run never reached the stand-in (no loadCodeAssist): the detector cannot fire; the CLI said: %s' % ctl_said)
if any(e['project'] or e['duet'] for e in ctl):
    fail('the control run (no project file, no GOOGLE_CLOUD_PROJECT) sent a project: %s' % json.dumps(ctl))

# the real run: the file ./stack wrote
with lock:
    log.clear()
said = drive_acp(env_for(b['env'], make_home('home-real'), True, None), b['args'], FOLDER, 'real')
load, gen = seen('loadCodeAssist'), [e for e in seen() if e['method'] in ('generateContent', 'streamGenerateContent')]
problems = []
if not load:
    problems.append('no loadCodeAssist reached the stand-in (the CLI said: %s)' % said)
if any(e['project'] != PROJECT or e['duet'] != PROJECT for e in load):
    problems.append('loadCodeAssist carried %s, not %s' % (json.dumps(load), PROJECT))
if not gen:
    problems.append('no generateContent reached the stand-in (the CLI said: %s)' % said)
if any(e['project'] != PROJECT for e in gen):
    problems.append('generateContent carried %s, not %s' % (json.dumps(gen), PROJECT))
if problems:
    fail('; '.join(problems))
extra = ''
if MODE == 'code':
    with lock:
        log.clear()
    said = run_shell_way(env_for(dict(os.environ), make_home('home-shell'), True, None), FOLDER, 'shell')
    load2 = seen('loadCodeAssist')
    if not load2 or any(e['project'] != PROJECT for e in load2):
        fail('the Terminal way (gemini -p) sent %s, not %s; the CLI said: %s' % (json.dumps(load2), PROJECT, said))
    with lock:
        log.clear()
    said = run_shell_way(env_for(dict(os.environ), make_home('home-shell-own'), True, STRAY), FOLDER, 'shell-own')
    load3 = seen('loadCodeAssist')
    if not load3 or any(e['project'] != STRAY for e in load3):
        fail('the Terminal way with %s exported sent %s: a person\'s own export must stay; the CLI said: %s' % (STRAY, json.dumps(load3), said))
    extra = '; and the Terminal\'s own way (gemini -p) too, where a project exported in the shell (%s) stays' % STRAY
print('OK %s: Gemini CLI started as bn-coded starts it sent project %s in loadCodeAssist (%d) and generateContent (%d); the control (no file) sent none%s' % (
    MODE, PROJECT, len(load), len(gen), extra))
