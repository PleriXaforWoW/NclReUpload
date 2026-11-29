/**
 * script-export.js — 一键启动脚本导出（V1.0.15）
 *
 * HMCL 有"生成一键启动脚本"，NCL 原本只能从界面点启动。
 * 本模块把 buildLaunchCommand 产出的命令行，转成各平台的脚本文件，
 * 双击即可启动游戏。纯字符串处理，不执行任何命令。
 *
 * 与 HMCL 的区别：NCL 额外做"敏感信息脱敏"（可选导出不带 token 的模板），
 * 并对 Windows 路径、含空格参数做正确转义。
 */

/** 把命令按空格切段（保留引号内的空格），用于逐段展示/转义 */
function tokenize(cmd) {
  const out = [];
  let cur = '';
  let quote = null;
  for (const ch of String(cmd || '')) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Windows 批处理参数转义：只有含空格/特殊字符才加双引号 */
function quoteWin(arg) {
  const s = String(arg);
  if (!/[\s&|^<>"]/.test(s)) return s;
  return '"' + s.replace(/"/g, '""') + '"';
}

/** POSIX shell 参数转义：用单引号包裹，内部单引号用 '\'' 逃逸 */
function quotePosix(arg) {
  const s = String(arg);
  if (!/[\s$`"\\'!*?[\]{}();<>|&]/.test(s)) return s;
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/** 脱敏：把 -Dauth_access_token=xxx / --accessToken xxx 等替换成占位符 */
function sanitize(cmd, keepToken) {
  if (keepToken) return String(cmd || '');
  return String(cmd || '')
    .replace(/(-Dauth_access_token=|--accessToken\s+)(\S+)/gi, '$1<YOUR_TOKEN>')
    .replace(/(-Dauth_uuid=|--uuid\s+)(\S+)/gi, '$1<YOUR_UUID>')
    .replace(/(-Dauth_player_name=|--username\s+)(\S+)/gi, '$1<PLAYER_NAME>');
}

/**
 * 生成脚本。
 * platform: 'win' | 'mac' | 'linux'
 * options: { javaPath, keepToken, pause, name }
 */
function generate(command, platform, options) {
  const o = options || {};
  const cmd = sanitize(command, o.keepToken === true);
  const java = String(o.javaPath || 'java').trim() || 'java';
  let body = cmd.trim();
  // 若命令行本身以 java/java.exe 开头，允许替换成指定 java 路径
  if (body && /^"?java(\.exe)?"?\s/i.test(body) && o.javaPath) {
    body = body.replace(/^"?java(\.exe)?"?\s/i, quoteFor(platform, java) + ' ');
  }
  if (platform === 'win') {
    const lines = [
      '@echo off',
      'chcp 65001 >nul',
      `REM ${o.name || 'NCL 一键启动'}`,
      `cd /d "%~dp0"`,
      body,
    ];
    if (o.pause !== false) lines.push('if errorlevel 1 pause');
    return { ext: 'bat', filename: (o.name || '启动游戏') + '.bat', content: lines.join('\r\n') + '\r\n' };
  }
  if (platform === 'mac') {
    const lines = [
      '#!/bin/bash',
      `# ${o.name || 'NCL 一键启动'}`,
      'cd "$(dirname "$0")"',
      body,
    ];
    return { ext: 'command', filename: (o.name || '启动游戏') + '.command', content: lines.join('\n') + '\n' };
  }
  const lines = [
    '#!/bin/bash',
    `# ${o.name || 'NCL 一键启动'}`,
    'cd "$(dirname "$0")"',
    body,
  ];
  return { ext: 'sh', filename: (o.name || '启动游戏') + '.sh', content: lines.join('\n') + '\n' };
}

function quoteFor(platform, arg) {
  return platform === 'win' ? quoteWin(arg) : quotePosix(arg);
}

/** 预览：命令分段 + 是否含敏感信息 */
function preview(command) {
  const tokens = tokenize(command);
  const tokensLower = tokens.map((t) => t.toLowerCase());
  const hasToken = tokensLower.some((t) => /token|access/i.test(t) && t !== '<your_token>');
  return {
    tokenCount: tokens.length,
    tokens,
    hasSensitive: hasToken,
    tip: hasToken ? '当前命令含登录令牌，导出时建议关闭"保留令牌"' : '当前命令未发现登录令牌',
  };
}

module.exports = { tokenize, quoteWin, quotePosix, sanitize, generate, preview };
