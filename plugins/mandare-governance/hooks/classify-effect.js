/** @typedef {typeof Effect[keyof typeof Effect]} EffectClass */
/** @typedef {Record<string, unknown>} ToolInput */

export const Effect = Object.freeze({
  READ: 'READ',
  LOCAL_WRITE: 'LOCAL_WRITE',
  LOCAL_EXECUTION: 'LOCAL_EXECUTION',
  NETWORK_READ: 'NETWORK_READ',
  EXTERNAL_WRITE: 'EXTERNAL_WRITE',
  DESTRUCTIVE: 'DESTRUCTIVE',
  UNKNOWN: 'UNKNOWN',
})

const SAFE_BUILTINS = new Map([
  ['Read', Effect.READ],
  ['Glob', Effect.READ],
  ['Grep', Effect.READ],
  ['LS', Effect.READ],
  ['NotebookRead', Effect.READ],
  ['Skill', Effect.READ],
  ['AskUserQuestion', Effect.READ],
  ['TodoRead', Effect.READ],
  ['TaskOutput', Effect.READ],
  ['TaskGet', Effect.READ],
  ['TaskList', Effect.READ],
  ['ToolSearch', Effect.READ],
  ['LSP', Effect.READ],
  ['ListMcpResources', Effect.NETWORK_READ],
  ['ReadMcpResource', Effect.NETWORK_READ],
  ['ListMcpResourcesTool', Effect.NETWORK_READ],
  ['ReadMcpResourceTool', Effect.NETWORK_READ],
  ['ReadMcpResourceDirTool', Effect.NETWORK_READ],
  ['WebFetch', Effect.NETWORK_READ],
  ['WebSearch', Effect.NETWORK_READ],
  ['Edit', Effect.LOCAL_WRITE],
  ['Write', Effect.LOCAL_WRITE],
  ['MultiEdit', Effect.LOCAL_WRITE],
  ['NotebookEdit', Effect.LOCAL_WRITE],
  ['TodoWrite', Effect.LOCAL_WRITE],
  ['TaskCreate', Effect.LOCAL_WRITE],
  ['TaskUpdate', Effect.LOCAL_WRITE],
  ['TaskStop', Effect.LOCAL_WRITE],
  ['Task', Effect.LOCAL_EXECUTION],
  ['Agent', Effect.LOCAL_EXECUTION],
  ['KillShell', Effect.LOCAL_EXECUTION],
  ['EnterPlanMode', Effect.READ],
  ['ExitPlanMode', Effect.READ],
])

// Commands are analysed token by token (see classifyCommandTokens), so global
// options such as `git -C dir push` or wrappers such as `sudo` cannot hide them.
// These patterns cover effects that live in the text itself (SQL, devices).
const DESTRUCTIVE_BASH = [
  /\b(?:drop\s+(?:database|table)|truncate\s+table)\b/i,
  /\bmkfs(?:\.[A-Za-z0-9_-]+)?\b/i,
  /\bdd\b[^\n;&|]*\bof=\/dev\//i,
]

// UNKNOWN sits below the guarded effects so a known destructive part still names the prompt.
/** @type {EffectClass[]} */
const RANK = [Effect.LOCAL_EXECUTION, Effect.NETWORK_READ, Effect.UNKNOWN, Effect.EXTERNAL_WRITE, Effect.DESTRUCTIVE]

/**
 * @param {EffectClass} a
 * @param {EffectClass} b
 * @returns {EffectClass}
 */
function stronger(a, b) {
  return RANK.indexOf(b) > RANK.indexOf(a) ? b : a
}

// Options that take a separate value, per command, so the value is not read as the subcommand.
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix'])
const GH_VALUE_OPTIONS = new Set(['-R', '--repo', '--hostname'])

// Built-in git subcommands. Any other word is an alias (`-c alias.p=push`, ~/.gitconfig)
// or an external `git-*` program, so what it does is unknown. Git ignores aliases
// that shadow a built-in, so a word in this set means the built-in.
const GIT_BUILTINS = new Set([
  'add', 'am', 'annotate', 'apply', 'archive', 'bisect', 'blame', 'branch', 'bundle', 'cat-file',
  'check-attr', 'check-ignore', 'check-mailmap', 'check-ref-format', 'checkout', 'checkout-index',
  'cherry', 'cherry-pick', 'clean', 'clone', 'column', 'commit', 'commit-graph', 'commit-tree',
  'config', 'count-objects', 'describe', 'diff', 'diff-files', 'diff-index', 'diff-tree',
  'difftool', 'fetch', 'for-each-ref', 'format-patch', 'fsck', 'gc', 'grep', 'hash-object', 'help',
  'init', 'interpret-trailers', 'log', 'ls-files', 'ls-remote', 'ls-tree', 'maintenance', 'merge',
  'merge-base', 'merge-file', 'merge-tree', 'mergetool', 'mktag', 'mktree', 'mv', 'name-rev',
  'notes', 'pack-refs', 'prune', 'pull', 'push', 'range-diff', 'read-tree', 'rebase', 'reflog',
  'remote', 'repack', 'replace', 'rerere', 'reset', 'restore', 'rev-list', 'rev-parse', 'revert',
  'rm', 'send-email', 'shortlog', 'show', 'show-branch', 'show-ref', 'sparse-checkout', 'stash',
  'status', 'submodule', 'switch', 'symbolic-ref', 'tag', 'update-index', 'update-ref', 'var',
  'verify-commit', 'verify-tag', 'version', 'whatchanged', 'worktree', 'write-tree',
])

// gh subcommands that only read. Any other gh subcommand needs approval.
const GH_READ = new Set([
  'view', 'list', 'ls', 'status', 'checks', 'diff', 'watch', 'download', 'clone', 'checkout',
  'browse', 'token', 'get', 'help', 'version',
])

/**
 * Index of the first non-option token at or after `from`.
 *
 * @param {string[]} tokens
 * @param {number} from
 * @param {Set<string>} valueOptions
 */
function skipOptions(tokens, from, valueOptions) {
  let i = from
  for (let token = tokens[i]; token?.startsWith('-'); token = tokens[i]) {
    i += valueOptions.has(token) ? 2 : 1
  }
  return i
}

/** @param {string[]} args @param {string} letter @param {string} long */
function hasFlag(args, letter, long) {
  return args.some((arg) => arg === long || arg.startsWith(long + '=') || (/^-[A-Za-z]+$/.test(arg) && arg.includes(letter)))
}

/** @param {string[]} args */
function classifyGit(args) {
  const at = skipOptions(args, 0, GIT_VALUE_OPTIONS)
  const sub = args[at]
  const rest = args.slice(at + 1)
  if (sub === 'push') {
    const removes = rest.some((arg) => /^--(?:force|delete|mirror|prune)/.test(arg) || (/^-[A-Za-z]+$/.test(arg) && /[fd]/.test(arg)))
      || rest.some((arg) => /^[+:]./.test(arg))
    return removes ? Effect.DESTRUCTIVE : Effect.EXTERNAL_WRITE
  }
  if (sub === 'send-email') return Effect.EXTERNAL_WRITE
  if (sub === 'reset' && rest.includes('--hard')) return Effect.DESTRUCTIVE
  if (sub === 'clean' && hasFlag(rest, 'f', '--force')) return Effect.DESTRUCTIVE
  if (sub === 'fetch' || sub === 'ls-remote') return Effect.NETWORK_READ
  return sub === undefined || GIT_BUILTINS.has(sub) ? Effect.LOCAL_EXECUTION : Effect.UNKNOWN
}

/** @param {string[]} args */
function classifyGh(args) {
  const at = skipOptions(args, 0, GH_VALUE_OPTIONS)
  const group = args[at]
  if (group === undefined || group === 'search' || GH_READ.has(group)) return Effect.NETWORK_READ
  if (group === 'api') return classifyGhApi(args.slice(at + 1))
  const subAt = skipOptions(args, at + 1, GH_VALUE_OPTIONS)
  const sub = args[subAt]
  if (sub === 'delete') return Effect.DESTRUCTIVE
  if (sub !== undefined && GH_READ.has(sub)) return Effect.NETWORK_READ
  return Effect.EXTERNAL_WRITE
}

// gh api short options that take a value; in a cluster such as `-iXDELETE` the rest is that value.
const GH_API_VALUE_SHORT = new Set('XHfFqtp')
const GH_API_FIELD = new Set(['-f', '-F', '--field', '--raw-field', '--input'])

const GH_API_VALUE_OPTIONS = new Set([
  '-X', '--method', '-H', '--header', '-f', '-F', '--field', '--raw-field', '--input',
  '-q', '--jq', '-t', '--template', '--hostname', '-p', '--preview', '--cache',
])

/**
 * gh api: an explicit non-GET method, or field/input flags without an explicit
 * method (implicit POST), writes. Option values are consumed first, so a value
 * such as `--template '-XGET'` is never read as a method.
 *
 * @param {string[]} args
 */
function classifyGhApi(args) {
  let method = null
  let sendsFields = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (!arg.startsWith('-') || arg === '-') continue
    /** @type {string} */ let name
    /** @type {string | undefined} */ let attached
    if (arg.startsWith('--')) {
      name = arg.split('=')[0] ?? arg
      attached = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : undefined
    } else {
      // Boolean letters (`-i`) may precede the one that takes a value.
      let j = 1
      while (j < arg.length && !GH_API_VALUE_SHORT.has(arg[j] ?? '')) j += 1
      if (j >= arg.length) continue
      name = `-${arg[j]}`
      attached = arg.length > j + 1 ? arg.slice(j + 1).replace(/^=/, '') : undefined
    }
    const value = attached ?? (GH_API_VALUE_OPTIONS.has(name) ? args[++i] : undefined)
    if (name === '-X' || name === '--method') method = String(value ?? '').toUpperCase()
    if (GH_API_FIELD.has(name)) sendsFields = true
  }
  if (method !== null) return method === 'GET' || method === 'HEAD' ? Effect.NETWORK_READ : Effect.EXTERNAL_WRITE
  return sendsFields ? Effect.EXTERNAL_WRITE : Effect.NETWORK_READ
}

const READ_METHOD = /^(?:GET|HEAD)$/i
// curl short options whose value follows; letters after one of these are its value.
const CURL_VALUE_SHORT = new Set('oHAubceKxwrmEYyzQCPDU')

/**
 * curl writes when it sends a body (-d/-F/-T, --data*, --form*, --json,
 * --upload-file) or a non-GET method, alone or inside a short-option cluster
 * such as `-sSX POST`. Case matters: -f (fail) and -D (dump headers) send nothing.
 *
 * @param {string[]} args
 */
function classifyCurl(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (arg.startsWith('--')) {
      const name = (arg.split('=')[0] ?? arg).replace(/^--expand-/, '--')
      if (/^--(?:data|form|json|upload-file|quote)/.test(name)) return Effect.EXTERNAL_WRITE
      if (name === '--request') {
        const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[i + 1]
        if (!READ_METHOD.test(value ?? '')) return Effect.EXTERNAL_WRITE
      }
      continue
    }
    if (!/^-[^-]/.test(arg)) continue
    for (let j = 1; j < arg.length; j += 1) {
      const letter = arg[j] ?? ''
      if ('dFTQ'.includes(letter)) return Effect.EXTERNAL_WRITE
      if (letter === 'X') {
        if (!READ_METHOD.test(arg.slice(j + 1) || args[i + 1] || '')) return Effect.EXTERNAL_WRITE
        break
      }
      if (CURL_VALUE_SHORT.has(letter)) break
    }
  }
  return Effect.NETWORK_READ
}

const WGET_SENDS = /^(?:postdata|postfile|bodydata|bodyfile|method=(?!(?:get|head)$))/i

/** @param {string[]} args */
function classifyWget(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (/^--(?:post-data|post-file|body-data|body-file)/.test(arg)) return Effect.EXTERNAL_WRITE
    // `-e post_data=x` / `--execute=method=PUT` set the same things as the long options.
    const run = /^(?:--execute=|--execute$|-[A-Za-z]*?e)(.*)$/.exec(arg)
    if (run && WGET_SENDS.test((run[1] || args[i + 1] || '').replace(/[-_\s]/g, ''))) return Effect.EXTERNAL_WRITE
    if (/^--method(?:=|$)/.test(arg)) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[i + 1]
      if (!READ_METHOD.test(value ?? '')) return Effect.EXTERNAL_WRITE
    }
  }
  return Effect.NETWORK_READ
}

/**
 * rsync touches another host when any operand is `host:path`, `user@host:path`
 * or `rsync://`. Either direction is guarded; a download costs one prompt.
 *
 * @param {string[]} args
 */
function classifyRsync(args) {
  const remote = args.some((arg) => !arg.startsWith('-') && /^(?:rsync:\/\/|[^/:]+:)/.test(arg))
  return remote ? Effect.EXTERNAL_WRITE : Effect.LOCAL_EXECUTION
}

/**
 * Subcommand rules for tools whose effect is named by a word anywhere in their
 * arguments. Any destructive or write word decides, wherever it sits, so a
 * global option the table does not know cannot hide it. With `reads`, only the
 * listed subcommands pass; anything else is treated as a write.
 *
 * @type {Map<string, { destructive?: string[], writes?: string[], reads?: string[], valueOptions?: string[] }>}
 */
const SUBCOMMAND_RULES = new Map([
  ['kubectl', {
    destructive: ['delete', 'drain'],
    writes: [
      'apply', 'create', 'patch', 'replace', 'scale', 'autoscale', 'edit', 'set', 'label', 'annotate',
      'rollout', 'exec', 'cp', 'run', 'expose', 'cordon', 'uncordon', 'taint', 'attach',
      'port-forward', 'proxy', 'debug', 'reconcile',
    ],
    reads: [
      'get', 'describe', 'logs', 'top', 'explain', 'version', 'api-resources', 'api-versions',
      'cluster-info', 'config', 'auth', 'diff', 'wait', 'events', 'completion', 'help', 'options',
    ],
    valueOptions: [
      '--context', '--namespace', '-n', '--kubeconfig', '--cluster', '--user', '--username', '-s',
      '--server', '--token', '--as', '--as-group', '--as-uid', '--request-timeout',
      '--certificate-authority', '--client-certificate', '--client-key', '--cache-dir',
      '--tls-server-name', '--password', '-v', '--v',
    ],
  }],
  ['terraform', {
    destructive: ['destroy', '-destroy'],
    writes: [
      'apply', 'import', 'taint', 'untaint', 'force-unlock',
      '-force-copy', '--force-copy', '-migrate-state', '--migrate-state',
    ],
    reads: ['plan', 'validate', 'fmt', 'init', 'show', 'output', 'version', 'providers', 'graph', 'console', 'get'],
  }],
  ['docker', { writes: ['push'], writesPattern: /(?:^--push(?!=false))|type=registry|push=true/ }],
  ['npm', { destructive: ['unpublish'], writes: ['publish'] }],
  ['pnpm', { writes: ['publish'] }],
  ['yarn', { writes: ['publish'] }],
  ['twine', { writes: ['upload'] }],
])

/**
 * @param {{ destructive?: string[], writes?: string[], writesPattern?: RegExp, reads?: string[], valueOptions?: string[] }} rule
 * @param {string[]} args
 * @returns {EffectClass}
 */
function classifySubcommand(rule, args) {
  if (args.some((arg) => rule.destructive?.includes(arg))) return Effect.DESTRUCTIVE
  if (args.some((arg) => rule.writes?.includes(arg) || rule.writesPattern?.test(arg))) return Effect.EXTERNAL_WRITE
  const sub = args[skipOptions(args, 0, new Set(rule.valueOptions ?? []))]
  if (sub !== undefined && EXPANSION.test(sub)) return Effect.UNKNOWN
  if (!rule.reads) return Effect.LOCAL_EXECUTION
  return sub !== undefined && rule.reads.includes(sub) ? Effect.NETWORK_READ : Effect.EXTERNAL_WRITE
}

/** @param {string[]} args */
function classifyRm(args) {
  const recursive = hasFlag(args, 'r', '--recursive') || hasFlag(args, 'R', '--recursive')
  return recursive && hasFlag(args, 'f', '--force') ? Effect.DESTRUCTIVE : Effect.LOCAL_EXECUTION
}

/** @type {Map<string, (args: string[]) => EffectClass>} */
const PROGRAMS = new Map([
  ['git', classifyGit],
  ['gh', classifyGh],
  ['rm', classifyRm],
  ['curl', classifyCurl],
  ['wget', classifyWget],
  ['rsync', classifyRsync],
  ['ssh', () => Effect.EXTERNAL_WRITE],
  ['scp', () => Effect.EXTERNAL_WRITE],
  ['sftp', () => Effect.EXTERNAL_WRITE],
  ['find', (args) => (args.includes('-delete') ? Effect.DESTRUCTIVE : Effect.LOCAL_EXECUTION)],
])

// A word that still holds shell syntax came from quotes (`bash -c '...'`, `ssh host "..."`).
const NESTED_COMMAND = /[\s;&|`]|\$\(/
const MAX_NESTING = 8

// A parameter expansion (`$G`, `${CMD}`, `$1`); its value is not known until the shell runs.
const EXPANSION = /\$[A-Za-z_{(0-9@*#?!$-]|`/
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
// Words after which the next word is run as a command.
const RUNS_NEXT = new Set([
  'sudo', 'doas', 'env', 'exec', 'command', 'builtin', 'xargs', 'nohup', 'time', 'nice', 'timeout',
  'eval', '-c',
])

// `-S'git push'`, `-iS'git push'`, `--split-string='git push'`: the command is glued to the option.
const GLUED_SPLIT = /^(?:--split-string=|-[A-Za-z]*S)(?=.)/

/**
 * `env -S'git push'` glues the command to the option. The split words are put in
 * place once, so the work stays linear; anything still glued is unknown.
 *
 * @param {string[]} tokens
 * @param {number} depth
 * @returns {EffectClass}
 */
function classifySplitStrings(tokens, depth) {
  const env = tokens.findIndex((token) => token.split('/').at(-1) === 'env')
  if (env < 0 || !tokens.slice(env + 1).some((token) => GLUED_SPLIT.test(token))) return Effect.LOCAL_EXECUTION
  /** @type {string[]} */
  const expanded = []
  for (const [i, token] of tokens.entries()) {
    const option = i > env ? GLUED_SPLIT.exec(token) : null
    if (!option) {
      expanded.push(token)
      continue
    }
    const words = shellSegments(token.slice(option[0].length))?.flat()
    if (!words || words.some((word) => GLUED_SPLIT.test(word))) return Effect.UNKNOWN
    expanded.push(...words)
  }
  return classifyCommandTokens(expanded, depth)
}

/**
 * Looks at every position in a command segment, not only the first word, so
 * `sudo rm -rf`, `xargs git push` and `bash -c 'git push'` are still seen.
 * A mention such as `echo git push` is over-classified; that costs a prompt.
 *
 * @param {string[]} tokens
 * @param {number} depth
 * @returns {EffectClass}
 */
function classifyCommandTokens(tokens, depth) {
  let effect = /** @type {EffectClass} */ (Effect.LOCAL_EXECUTION)
  const start = tokens.findIndex((token) => !ASSIGNMENT.test(token))
  tokens.forEach((token, i) => {
    const program = token.split('/').at(-1) ?? ''
    // `$G push`, `sudo $CMD`, `eval "$X"`: the program that runs is not in the text.
    const runsHere = i === start || RUNS_NEXT.has((tokens[i - 1] ?? '').split('/').at(-1) ?? '')
    if (runsHere && EXPANSION.test(token)) effect = stronger(effect, Effect.UNKNOWN)
    const args = tokens.slice(i + 1)
    const handler = PROGRAMS.get(program)
    const rule = SUBCOMMAND_RULES.get(program)
    if (handler) effect = stronger(effect, handler(args))
    else if (rule) effect = stronger(effect, classifySubcommand(rule, args))
    if (NESTED_COMMAND.test(token)) effect = stronger(effect, classifyShell(token, depth + 1))
  })
  return stronger(effect, classifySplitStrings(tokens, depth))
}

/**
 * Splits a command into segments of words the way a POSIX shell would for this
 * purpose: separators (`; & | newline ( ) \` { }` and `$(`) end a segment only
 * outside quotes, quoted text keeps its word boundaries (including empty
 * words), and backslash escapes the next character. Returns null when a quote
 * is left open, since the word boundaries are then unknown.
 *
 * @param {string} command
 * @returns {string[][] | null}
 */
export function shellSegments(command) {
  /** @type {string[][]} */
  const segments = []
  /** @type {string[]} */
  let words = []
  /** @type {string | null} */
  let word = null
  /** @type {string | null} */
  let quote = null
  // The word after `<` or `>` is a target, kept only when it holds a command (`bash <<<'git push'`).
  let redirect = false
  const endWord = () => {
    if (word !== null) {
      if (!redirect) words.push(word)
      else if (NESTED_COMMAND.test(word)) segments.push([word])
      redirect = false
    }
    word = null
  }
  const endSegment = () => {
    endWord()
    if (words.length > 0) segments.push(words)
    words = []
    redirect = false
  }
  let i = 0
  while (i < command.length) {
    const c = command[i] ?? ''
    const next = command[i + 1] ?? ''
    if (quote === "'") {
      if (c === "'") quote = null
      else word += c
    } else if (quote === '"') {
      if (c === '"') quote = null
      else if (c === '\\' && '"\\$`\n'.includes(next) && next !== '') word = (word ?? '') + (command[++i] ?? '')
      else word += c
    } else if (c === '\\') {
      if (next !== '\n' && next !== '') word = (word ?? '') + next
      i += 1
    } else if (c === "'" || c === '"') {
      quote = c
      word = word ?? ''
    } else if (c === ' ' || c === '\t') {
      endWord()
    } else if (c === '<' || c === '>' || (c === '&' && next === '>')) {
      if (word !== null && /^\d+$/.test(word)) word = null
      endWord()
      redirect = true
      if (c === '&' || next === '&' || (c === '>' && next === '|')) i += 1
    } else if (c === '$' && next === '(') {
      endSegment()
      i += 1
    } else if (c === '$' && next === '{' && /^\$\{[^}`$]*\}/.test(command.slice(i))) {
      // `${NAME}` is one word, not the `{` of a group. One holding `$(` or a backtick
      // is left to the separators below, so the command inside it is still seen.
      const close = command.indexOf('}', i)
      word = (word ?? '') + command.slice(i, close + 1)
      i = close
    } else if (';&|\n()`{}'.includes(c)) {
      endSegment()
    } else {
      word = (word ?? '') + c
    }
    i += 1
  }
  if (quote !== null) return null
  endSegment()
  return segments
}

/**
 * `git $(printf push)` runs a subcommand the text does not name. Each `$(...)` and
 * backtick pair becomes `$_`, so the outer command keeps its shape.
 *
 * @param {string} command
 */
function collapseSubstitutions(command) {
  let outer = command
  let previous
  do {
    previous = outer
    outer = outer.replace(/[$<>]\([^()`]*\)|`[^`]*`/g, '$$_')
  } while (outer !== previous)
  return outer
}

const QUOTED_OR_ESCAPED = /\\.|'[^']*'|"(?:\\.|[^"\\])*"/g

/**
 * @param {string} command
 * @param {number} depth
 * @returns {EffectClass}
 */
function classifyShell(command, depth) {
  const outer = collapseSubstitutions(command)
  // A process substitution that could not be collapsed would split the command around it.
  const effect = stronger(classifySegments(command, depth), /[<>]\(/.test(outer.replace(QUOTED_OR_ESCAPED, '')) ? Effect.UNKNOWN : Effect.LOCAL_EXECUTION)
  // A quoted single word (`"$(date)"`) is an argument, not a command to read again.
  if (outer === command || (depth > 0 && !/\s/.test(outer.trim()))) return effect
  return stronger(effect, classifySegments(outer, depth))
}

/**
 * @param {string} command
 * @param {number} depth
 * @returns {EffectClass}
 */
function classifySegments(command, depth) {
  const segments = depth > MAX_NESTING ? null : shellSegments(command)
  if (segments === null) return Effect.UNKNOWN
  return segments.map((tokens) => classifyCommandTokens(tokens, depth)).reduce((a, b) => stronger(a, b), Effect.LOCAL_EXECUTION)
}

const MCP_DESTRUCTIVE = new Set([
  'delete', 'destroy', 'purge', 'drop', 'wipe',
])

const MCP_WRITE = new Set([
  'create', 'update', 'write', 'patch', 'put', 'post', 'send', 'forward',
  'merge', 'close', 'reopen', 'add', 'remove', 'archive', 'restore', 'approve',
  'dismiss', 'resolve', 'unresolve', 'enable', 'disable', 'upload',
  'deploy', 'publish', 'trigger', 'cancel', 'invite', 'assign', 'label', 'comment',
  'react', 'convert', 'mark', 'move', 'rename', 'set', 'submit', 'reply',
])

// Names that say the operation runs whatever it is given. A read verb beside one
// of these proves nothing (`query_database` runs SQL), so the call is UNKNOWN.
const MCP_OPEN_ENDED = new Set([
  'execute', 'exec', 'run', 'sql', 'rpc', 'graphql', 'mutation', 'command', 'eval', 'script',
  'invoke', 'database', 'db',
])

const MCP_READ = new Set([
  'get', 'fetch', 'list', 'search', 'read', 'find', 'query', 'view', 'inspect',
  'compare', 'download', 'check', 'lookup', 'validate', 'verify', 'status', 'diff',
  'history', 'show', 'describe', 'count',
])

/**
 * @param {string} tool
 * @param {ToolInput} [input]
 * @returns {EffectClass}
 */
export function classifyToolCall(tool, input = {}) {
  if (tool === 'Bash') return classifyBash(String(input.command ?? ''))
  if (SAFE_BUILTINS.has(tool)) return SAFE_BUILTINS.get(tool) ?? Effect.UNKNOWN
  if (/^mcp__/i.test(tool)) return classifyMcp(tool)
  return Effect.UNKNOWN
}

/**
 * @param {string} command
 * @returns {EffectClass}
 */
export function classifyBash(command) {
  if (!command.trim()) return Effect.UNKNOWN
  const effect = classifyShell(command, 0)
  return DESTRUCTIVE_BASH.some((pattern) => pattern.test(command)) ? Effect.DESTRUCTIVE : effect
}

/**
 * @param {string} tool
 * @returns {EffectClass}
 */
export function classifyMcp(tool) {
  const operation = String(tool).split('__').filter(Boolean).at(-1) ?? ''
  const tokens = operation.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_-]+/).filter(Boolean)
  if (tokens.some((token) => MCP_DESTRUCTIVE.has(token))) return Effect.DESTRUCTIVE
  if (tokens.some((token) => MCP_WRITE.has(token))) return Effect.EXTERNAL_WRITE
  if (tokens.some((token) => MCP_OPEN_ENDED.has(token))) return Effect.UNKNOWN
  if (tokens.some((token) => MCP_READ.has(token))) return Effect.NETWORK_READ
  return Effect.UNKNOWN
}

/**
 * @param {object | null | undefined} event
 * @returns {ToolInput}
 */
export function toolInput(event) {
  /** @type {ToolInput} */
  const input = {}
  for (const [key, value] of Object.entries(event ?? {})) {
    if (['tool', 'tool_use_id', 'agentId', 'agent_id'].includes(key)) continue
    input[key] = value
  }
  return input
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const record = /** @type {Record<string, unknown>} */ (value)
  return '{' + Object.keys(record).sort(byCodeUnit).map((key) => JSON.stringify(key) + ':' + stableStringify(record[key])).join(',') + '}'
}

// Code-unit order, as the default sort did; locale order would change existing fingerprints.
/** @param {string} a @param {string} b */
function byCodeUnit(a, b) {
  if (a === b) return 0
  return a < b ? -1 : 1
}

export const MAX_REVIEW_CHARS = 4000

// C0/C1 controls (except tab and newline), zero-width and bidirectional
// formatting characters can make a terminal draw something other than what runs.
const UNSAFE_DISPLAY = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]|\p{Cf}/gu

/**
 * The whole invocation as a human must see it to approve it: a Bash command
 * verbatim, any other tool as its name and canonical arguments. Characters that
 * could alter how a terminal draws the text are shown as escapes.
 *
 * Returns null when the text is longer than a prompt can show for review; the
 * guard then denies instead of asking someone to approve what they cannot see.
 *
 * @param {string} tool
 * @param {ToolInput} input
 * @returns {string | null}
 */
export function reviewText(tool, input) {
  const raw = tool === 'Bash' ? String(input.command ?? '') : `${tool} ${stableStringify(input)}`
  const visible = raw.replace(UNSAFE_DISPLAY, (ch) => `\\u{${ch.codePointAt(0)?.toString(16)}}`)
  return visible.length > MAX_REVIEW_CHARS ? null : visible
}
