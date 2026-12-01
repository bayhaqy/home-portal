// Tiny, dependency-free syntax highlighter for code blocks. Produces React
// nodes (never HTML strings). One linear pass with a sticky-free global regex;
// the loop always advances, so a bad pattern can never hang the tab.
import type { ReactNode } from 'react';

type Lang = 'js' | 'py' | 'sh' | 'ps' | 'json' | 'css' | 'html' | 'sql' | 'yaml' | 'cs' | 'go' | 'rust' | 'plain';

const ALIASES: Record<string, Lang> = {
  js: 'js', javascript: 'js', jsx: 'js', ts: 'js', typescript: 'js', tsx: 'js', mjs: 'js', cjs: 'js', java: 'js', kotlin: 'js', c: 'js', cpp: 'js', 'c++': 'js', php: 'js', swift: 'js', dart: 'js',
  py: 'py', python: 'py',
  sh: 'sh', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh',
  ps: 'ps', ps1: 'ps', powershell: 'ps', pwsh: 'ps', bat: 'ps', cmd: 'ps',
  json: 'json', jsonc: 'json',
  css: 'css', scss: 'css',
  html: 'html', xml: 'html', svg: 'html', vue: 'html',
  sql: 'sql', postgres: 'sql', mysql: 'sql', sqlite: 'sql', tsql: 'sql',
  yaml: 'yaml', yml: 'yaml', toml: 'yaml', ini: 'yaml', env: 'yaml',
  cs: 'cs', csharp: 'cs', 'c#': 'cs',
  go: 'go', golang: 'go',
  rs: 'rust', rust: 'rust',
};

const KW: Partial<Record<Lang, string>> = {
  js: 'abstract|as|async|await|break|case|catch|class|const|continue|default|delete|do|else|enum|export|extends|false|finally|for|from|function|if|implements|import|in|instanceof|interface|let|new|null|of|private|protected|public|readonly|return|static|super|switch|this|throw|true|try|type|typeof|undefined|var|void|while|yield|fun|val|int|void|bool|string|number|echo',
  py: 'and|as|assert|async|await|break|class|continue|def|del|elif|else|except|False|finally|for|from|global|if|import|in|is|lambda|None|nonlocal|not|or|pass|raise|return|True|try|while|with|yield|self|print',
  sh: 'if|then|else|elif|fi|for|while|do|done|case|esac|function|in|return|export|local|echo|cd|sudo|exit|source|set|unset|readonly',
  ps: 'function|param|if|else|elseif|foreach|for|while|do|switch|return|try|catch|finally|throw|begin|process|end|in|true|false|null|Get-[A-Za-z]+|Set-[A-Za-z]+|New-[A-Za-z]+|Remove-[A-Za-z]+|Write-[A-Za-z]+|Invoke-[A-Za-z]+|Start-[A-Za-z]+|Stop-[A-Za-z]+|Select-[A-Za-z]+|Where-[A-Za-z]+|ForEach-[A-Za-z]+|Test-[A-Za-z]+|Out-[A-Za-z]+',
  json: 'true|false|null',
  css: 'important|media|import|from|to|and|not|only',
  sql: 'select|from|where|and|or|not|insert|into|values|update|set|delete|create|table|view|index|drop|alter|join|left|right|inner|outer|full|on|as|group|by|order|having|limit|offset|union|all|distinct|case|when|then|else|end|null|is|in|exists|between|like|primary|key|foreign|references|with|over|partition|top|declare|begin|commit|rollback|merge|using|matched',
  yaml: 'true|false|null|yes|no|on|off',
  cs: 'abstract|as|async|await|base|bool|break|case|catch|class|const|continue|default|do|else|enum|false|finally|for|foreach|if|in|int|interface|internal|is|new|null|namespace|out|override|private|protected|public|readonly|ref|return|sealed|static|string|struct|switch|this|throw|true|try|using|var|virtual|void|while',
  go: 'break|case|chan|const|continue|default|defer|else|fallthrough|for|func|go|goto|if|import|interface|map|package|range|return|select|struct|switch|type|var|nil|true|false',
  rust: 'as|async|await|break|const|continue|crate|else|enum|extern|false|fn|for|if|impl|in|let|loop|match|mod|move|mut|pub|ref|return|self|Self|static|struct|super|trait|true|type|unsafe|use|where|while|Some|None|Ok|Err',
};

function commentRe(lang: Lang): string {
  switch (lang) {
    case 'py':
    case 'sh':
    case 'yaml':
      return '#[^\\n]*';
    case 'ps':
      return '<#[\\s\\S]*?#>|#[^\\n]*';
    case 'sql':
      return '--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
    case 'html':
      return '<!--[\\s\\S]*?-->';
    case 'css':
      return '\\/\\*[\\s\\S]*?\\*\\/';
    case 'json':
      return '\\/\\/[^\\n]*';
    default:
      return '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
  }
}

const STRING_RE = '"(?:[^"\\\\\\n]|\\\\.)*"|\'(?:[^\'\\\\\\n]|\\\\.)*\'|`(?:[^`\\\\]|\\\\.)*`';
const NUMBER_RE = '\\b(?:0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\b';

const CLS = {
  c: 'text-neutral-500 italic',
  s: 'text-emerald-300',
  n: 'text-amber-300',
  k: 'text-brand-300 font-semibold',
  v: 'text-sky-300',
  t: 'text-sky-300',
} as const;

const cache = new Map<Lang, string>();

function source(lang: Lang): string {
  const hit = cache.get(lang);
  if (hit) return hit;
  const parts = [`(${commentRe(lang)})`, `(${STRING_RE})`, `(${NUMBER_RE})`];
  const kw = KW[lang];
  parts.push(kw ? `(\\b(?:${kw})\\b)` : '(?!)');
  // variables ($x, %x%) for shells; tags/attrs for html
  if (lang === 'sh' || lang === 'ps') parts.push('(\\$\\{?[A-Za-z_][\\w:]*\\}?)');
  else if (lang === 'html') parts.push('(<\\/?[A-Za-z][\\w:-]*|\\/?>)');
  else if (lang === 'yaml') parts.push('(^[ \\t-]*[\\w.-]+(?=\\s*:))');
  else if (lang === 'json') parts.push('("(?:[^"\\\\\\n]|\\\\.)*"(?=\\s*:))');
  else parts.push('(?!)');
  // json keys must win over strings: put the key group first for json
  let src = parts.join('|');
  if (lang === 'json') src = [parts[4], parts[0], parts[1], parts[2], parts[3]].join('|');
  cache.set(lang, src);
  return src;
}

export function normalizeLang(l?: string): Lang {
  return (l && ALIASES[l.toLowerCase()]) || 'plain';
}

const MAX_HL = 60_000;

export function highlight(code: string, langName?: string): ReactNode[] {
  const lang = normalizeLang(langName);
  if (lang === 'plain' || code.length > MAX_HL) return [code];
  const flags = lang === 'sql' || lang === 'ps' ? 'gim' : 'gm';
  const re = new RegExp(source(lang), flags);
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  let guard = 0;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    if (++guard > 20_000) break;
    if (m[0].length === 0) {
      re.lastIndex = m.index + 1; // never loop on an empty match
      continue;
    }
    if (m.index > last) out.push(code.slice(last, m.index));
    let cls: string;
    if (lang === 'json') {
      cls = m[1] ? CLS.v : m[2] ? CLS.c : m[3] ? CLS.s : m[4] ? CLS.n : CLS.k;
    } else {
      cls = m[1] ? CLS.c : m[2] ? CLS.s : m[3] ? CLS.n : m[4] ? CLS.k : CLS.t;
    }
    out.push(
      <span key={k++} className={cls}>
        {m[0]}
      </span>,
    );
    last = m.index + m[0].length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}
