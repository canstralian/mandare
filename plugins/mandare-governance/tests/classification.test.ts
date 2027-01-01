import { expect, test } from 'claude-code/testing'
import { Effect, classifyBash, classifyMcp, classifyToolCall, reviewText } from '../hooks/classify-effect.js'

test('classifies known read and local tools without widening authority', async () => {
  expect(classifyToolCall('Read', { file_path: 'README.md' })).toBe(Effect.READ)
  expect(classifyToolCall('Edit', { file_path: 'README.md' })).toBe(Effect.LOCAL_WRITE)
  expect(classifyToolCall('WebFetch', { url: 'https://example.test' })).toBe(Effect.NETWORK_READ)
})

test('classifies bash external writes and destructive commands', async () => {
  expect(classifyBash('git push origin feature/mod')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash('git push --force origin main')).toBe(Effect.DESTRUCTIVE)
  expect(classifyBash('rm -rf build')).toBe(Effect.DESTRUCTIVE)
  expect(classifyBash('pytest -q')).toBe(Effect.LOCAL_EXECUTION)
})

test('classifies MCP mutation verbs and denies unknown operations by default', async () => {
  expect(classifyMcp('mcp__GitHub__fetch_file')).toBe(Effect.NETWORK_READ)
  expect(classifyMcp('mcp__GitHub__create_pull_request')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyMcp('mcp__GitHub__delete_file')).toBe(Effect.DESTRUCTIVE)
  expect(classifyMcp('mcp__new-server__teleport')).toBe(Effect.UNKNOWN)
})

test('classifies force, deletion and mirror pushes as destructive', async () => {
  for (const command of [
    'git push -fu origin main',
    'git push origin +main:main',
    'git push --force-with-lease=main:abc123 origin main',
    'git push origin --delete old-branch',
    'git push origin :old-branch',
    'git push --mirror backup',
  ]) {
    expect(classifyBash(command)).toBe(Effect.DESTRUCTIVE)
  }
  expect(classifyBash('git push origin my-fix')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash('git push --follow-tags origin v1')).toBe(Effect.EXTERNAL_WRITE)
})

test('classifies network mutation spellings as external writes, plain fetches as reads', async () => {
  for (const command of [
    'curl -d x=1 https://api.example.test',
    'curl -sS --data-binary @body.json https://api.example.test',
    'curl -F file=@a.txt https://api.example.test',
    'curl --json {} https://api.example.test',
    'curl -XPOST https://api.example.test',
    'curl --request=DELETE https://api.example.test/x',
    'wget --post-data a=1 https://api.example.test',
    'gh api repos/o/r/issues -f title=t',
    'gh api -X PATCH repos/o/r',
    'gh api --method=DELETE repos/o/r/git/refs/heads/x',
  ]) {
    expect(classifyBash(command)).toBe(Effect.EXTERNAL_WRITE)
  }
  expect(classifyBash('curl -sSfL -o out.tgz https://example.test/a.tgz')).toBe(Effect.NETWORK_READ)
  expect(classifyBash('gh api repos/o/r')).toBe(Effect.NETWORK_READ)
  expect(classifyBash('gh api -X GET search/issues -f q=bug')).toBe(Effect.NETWORK_READ)
})

test('maps this build\'s read-only built-ins and keeps every other unmapped tool unknown', async () => {
  expect(classifyToolCall('ToolSearch', { query: 'x' })).toBe(Effect.READ)
  expect(classifyToolCall('ReadMcpResourceTool', { server: 's', uri: 'u' })).toBe(Effect.NETWORK_READ)
  expect(classifyToolCall('ListMcpResourcesTool', {})).toBe(Effect.NETWORK_READ)
  for (const tool of ['SendMessage', 'Artifact', 'PushNotification', 'RemoteTrigger', 'PublishPlugin']) {
    expect(classifyToolCall(tool, {})).toBe(Effect.UNKNOWN)
  }
  expect(classifyMcp('mcp__github__pull_request_read')).toBe(Effect.NETWORK_READ)
  expect(classifyMcp('mcp__github__request_copilot_review')).toBe(Effect.UNKNOWN)
})

test('git aliases and external git-* commands are unknown, built-ins keep their class', async () => {
  for (const command of [
    'git -c alias.p=push p origin main',
    "git -c alias.x='!git push -f' x",
    'git --config-env=alias.p=GIT_ALIAS p origin',
    'git p origin main',
    'git lfs push origin main',
  ]) {
    expect(classifyBash(command)).toBe(Effect.UNKNOWN)
  }
  expect(classifyBash('git -c color.ui=always log --oneline')).toBe(Effect.LOCAL_EXECUTION)
  expect(classifyBash('git status')).toBe(Effect.LOCAL_EXECUTION)
  expect(classifyBash('git')).toBe(Effect.LOCAL_EXECUTION)
})

test('a program or subcommand named by a parameter expansion is unknown', async () => {
  for (const command of [
    'G=git; $G push --force',
    '${CMD} push',
    '"$G" push',
    'git $x origin',
    'git ${x} origin',
    'x=push; git "$x" origin',
    'sudo $X',
    'eval "$CMD"',
    'bash -c "$CMD"',
    'docker $x',
  ]) {
    expect(classifyBash(command)).toBe(Effect.UNKNOWN)
  }
  expect(classifyBash('echo $HOME ${PWD}')).toBe(Effect.LOCAL_EXECUTION)
  expect(classifyBash('FOO=1 make test')).toBe(Effect.LOCAL_EXECUTION)
  expect(classifyBash('echo ${X:-$(git push)}')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash('{ git push; }')).toBe(Effect.EXTERNAL_WRITE)
})

test('gh api reads a method or field flag inside a short-option cluster', async () => {
  expect(classifyBash('gh api -iXDELETE repos/o/r')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash('gh api -if title=x repos/o/r/issues')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash('gh api -iF a=1 repos/o/r/issues')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash('gh api -iXGET repos/o/r')).toBe(Effect.NETWORK_READ)
  expect(classifyBash('gh api -i repos/o/r')).toBe(Effect.NETWORK_READ)
})

test('env split-string glued to its option is still classified', async () => {
  expect(classifyBash("env -S'git push'")).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash("env --split-string='git push'")).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash("sudo env --split-string='git push --force'")).toBe(Effect.DESTRUCTIVE)
  expect(classifyBash('env --split-string="rm -rf /srv"')).toBe(Effect.DESTRUCTIVE)
  expect(classifyBash("env -S'ls -la'")).toBe(Effect.LOCAL_EXECUTION)
})

test('curl -O, kubectl auth reconcile and terraform state migration are writes', async () => {
  expect(classifyBash('curl -OXPOST https://example.test/hooks')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash('curl -O https://example.test/file')).toBe(Effect.NETWORK_READ)
  expect(classifyBash('kubectl auth reconcile -f rbac.yaml')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash('terraform init -force-copy')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash('terraform init -migrate-state')).toBe(Effect.EXTERNAL_WRITE)
})

test('a subcommand built by command substitution is unknown', async () => {
  expect(classifyBash('git $(printf push) origin main')).toBe(Effect.UNKNOWN)
  expect(classifyBash('git `printf push` origin main')).toBe(Effect.UNKNOWN)
  expect(classifyBash('git "$(printf push)" origin main')).toBe(Effect.UNKNOWN)
  expect(classifyBash('echo "$(date)"')).toBe(Effect.LOCAL_EXECUTION)
})

test('many glued split-string options stay cheap to classify', async () => {
  expect(classifyBash('env ' + '-Senv '.repeat(200) + 'ls')).toBe(Effect.LOCAL_EXECUTION)
  expect(classifyBash('env -S"-S\'git push\'"')).toBe(Effect.UNKNOWN)
})

test('the approval prompt escapes every Unicode format control', async () => {
  const shown = reviewText('Bash', { command: 'git push \u061c\u2060 main' })
  expect(shown).toBe('git push \\u{61c}\\u{2060} main')
})

test('redirects, ssh, buildx publishing and curl or wget side doors need approval', async () => {
  for (const command of [
    'git>/dev/null push origin main',
    'git 2>&1 push origin main',
    'git &>/dev/null push origin main',
    "bash <<<'git push'",
    'ssh deploy-host touch /srv/app/marker',
    'docker buildx build --push -t x/y .',
    'docker buildx build -o type=registry .',
    'docker buildx build --output=type=image,push=true .',
    'curl --expand-data x=1 https://example.test/hooks',
    "curl -Q 'DELE file' ftp://example.test/file",
    "curl --quote 'DELE file' ftp://example.test/file",
    'wget -e post_data=x=1 https://example.test/hooks',
    'wget --execute=method=PUT https://example.test/hooks',
  ]) {
    expect(classifyBash(command)).toBe(Effect.EXTERNAL_WRITE)
  }
  expect(classifyBash('wget -e robots=off https://example.test/a')).toBe(Effect.NETWORK_READ)
  expect(classifyBash('docker buildx build -t x/y . >"$LOG" 2>&1')).toBe(Effect.LOCAL_EXECUTION)
  expect(classifyBash('echo done > "$OUT"')).toBe(Effect.LOCAL_EXECUTION)
})

test('a process substitution cannot split a command around it', async () => {
  expect(classifyBash('git > >(cat) push origin main')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash('git < <(printf "") push origin main')).toBe(Effect.EXTERNAL_WRITE)
  expect(classifyBash("git > >(cat '(') push origin main")).toBe(Effect.UNKNOWN)
  expect(classifyBash('diff <(git log) <(git diff)')).toBe(Effect.LOCAL_EXECUTION)
  expect(classifyBash('node -e "[1].map(x=>(f(x)))"')).toBe(Effect.LOCAL_EXECUTION)
})
