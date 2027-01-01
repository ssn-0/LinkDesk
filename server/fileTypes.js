'use strict';

/**
 * 文件类型识别：扩展名 + MIME 双重判断，覆盖日常办公、设计、工程、国产格式。
 * category 决定图标样式，previewType 决定在线预览方式。
 */

const EXT_MAP = {
  // 图片
  jpg: ['image', 'image/jpeg', '图片'],
  jpeg: ['image', 'image/jpeg', '图片'],
  png: ['image', 'image/png', '图片'],
  gif: ['image', 'image/gif', '动图'],
  webp: ['image', 'image/webp', '图片'],
  bmp: ['image', 'image/bmp', '图片'],
  svg: ['image', 'image/svg+xml', '矢量图'],
  ico: ['image', 'image/x-icon', '图标'],
  avif: ['image', 'image/avif', '图片'],
  heic: ['image', 'image/heic', '照片'],
  heif: ['image', 'image/heif', '照片'],
  tif: ['image', 'image/tiff', '图片'],
  tiff: ['image', 'image/tiff', '图片'],
  jfif: ['image', 'image/jpeg', '图片'],

  // 视频
  mp4: ['video', 'video/mp4', '视频'],
  mov: ['video', 'video/quicktime', '视频'],
  webm: ['video', 'video/webm', '视频'],
  mkv: ['video', 'video/x-matroska', '视频'],
  avi: ['video', 'video/x-msvideo', '视频'],
  m4v: ['video', 'video/mp4', '视频'],
  flv: ['video', 'video/x-flv', '视频'],
  wmv: ['video', 'video/x-ms-wmv', '视频'],
  '3gp': ['video', 'video/3gpp', '视频'],

  // 音频
  mp3: ['audio', 'audio/mpeg', '音频'],
  wav: ['audio', 'audio/wav', '音频'],
  ogg: ['audio', 'audio/ogg', '音频'],
  m4a: ['audio', 'audio/mp4', '音频'],
  flac: ['audio', 'audio/flac', '音频'],
  aac: ['audio', 'audio/aac', '音频'],
  wma: ['audio', 'audio/x-ms-wma', '音频'],
  amr: ['audio', 'audio/amr', '语音'],

  // PDF 与办公文档
  pdf: ['pdf', 'application/pdf', 'PDF 文档'],
  doc: ['word', 'application/msword', 'Word 文档'],
  docx: ['word', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Word 文档'],
  docm: ['word', 'application/vnd.ms-word.document.macroEnabled.12', 'Word 文档'],
  rtf: ['word', 'application/rtf', '富文本文档'],
  wps: ['word', 'application/vnd.ms-works', 'WPS 文字'],
  dot: ['word', 'application/msword', 'Word 模板'],
  dotx: ['word', 'application/vnd.openxmlformats-officedocument.wordprocessingml.template', 'Word 模板'],

  xls: ['excel', 'application/vnd.ms-excel', 'Excel 表格'],
  xlsx: ['excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Excel 表格'],
  xlsm: ['excel', 'application/vnd.ms-excel.sheet.macroEnabled.12', 'Excel 表格'],
  xlsb: ['excel', 'application/vnd.ms-excel.sheet.binary.macroEnabled.12', 'Excel 表格'],
  et: ['excel', 'application/vnd.ms-excel', 'WPS 表格'],
  ods: ['excel', 'application/vnd.oasis.opendocument.spreadsheet', '电子表格'],
  csv: ['text', 'text/csv', 'CSV 表格'],

  ppt: ['ppt', 'application/vnd.ms-powerpoint', 'PPT 演示'],
  pptx: ['ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'PPT 演示'],
  pptm: ['ppt', 'application/vnd.ms-powerpoint.presentation.macroEnabled.12', 'PPT 演示'],
  ppsx: ['ppt', 'application/vnd.openxmlformats-officedocument.presentationml.slideshow', 'PPT 放映'],
  pps: ['ppt', 'application/vnd.ms-powerpoint', 'PPT 放映'],
  dps: ['ppt', 'application/vnd.ms-powerpoint', 'WPS 演示'],
  odp: ['ppt', 'application/vnd.oasis.opendocument.presentation', '演示文稿'],

  ofd: ['pdf', 'application/ofd', 'OFD 文档'],

  // 文本与代码（支持内容预览）
  txt: ['text', 'text/plain', '文本文档'],
  text: ['text', 'text/plain', '文本文档'],
  log: ['text', 'text/plain', '日志文件'],
  md: ['code', 'text/markdown', 'Markdown'],
  markdown: ['code', 'text/markdown', 'Markdown'],
  json: ['code', 'application/json', 'JSON 数据'],
  xml: ['code', 'application/xml', 'XML 文件'],
  yaml: ['code', 'text/yaml', 'YAML 配置'],
  yml: ['code', 'text/yaml', 'YAML 配置'],
  toml: ['code', 'text/plain', 'TOML 配置'],
  ini: ['code', 'text/plain', '配置文件'],
  conf: ['code', 'text/plain', '配置文件'],
  cfg: ['code', 'text/plain', '配置文件'],
  properties: ['code', 'text/plain', '配置文件'],
  env: ['code', 'text/plain', '环境配置'],
  html: ['code', 'text/html', 'HTML 网页'],
  htm: ['code', 'text/html', 'HTML 网页'],
  css: ['code', 'text/css', 'CSS 样式'],
  js: ['code', 'text/javascript', 'JS 脚本'],
  mjs: ['code', 'text/javascript', 'JS 脚本'],
  cjs: ['code', 'text/javascript', 'JS 脚本'],
  ts: ['code', 'text/x-typescript', 'TS 脚本'],
  tsx: ['code', 'text/x-typescript', 'TSX 组件'],
  jsx: ['code', 'text/javascript', 'JSX 组件'],
  vue: ['code', 'text/html', 'Vue 组件'],
  py: ['code', 'text/x-python', 'Python 脚本'],
  java: ['code', 'text/x-java-source', 'Java 源码'],
  c: ['code', 'text/x-c', 'C 源码'],
  h: ['code', 'text/x-c', 'C 头文件'],
  cpp: ['code', 'text/x-c++', 'C++ 源码'],
  hpp: ['code', 'text/x-c++', 'C++ 头文件'],
  cs: ['code', 'text/x-csharp', 'C# 源码'],
  go: ['code', 'text/x-go', 'Go 源码'],
  rs: ['code', 'text/x-rust', 'Rust 源码'],
  php: ['code', 'text/x-php', 'PHP 脚本'],
  rb: ['code', 'text/x-ruby', 'Ruby 脚本'],
  sh: ['code', 'application/x-sh', 'Shell 脚本'],
  bash: ['code', 'application/x-sh', 'Shell 脚本'],
  bat: ['code', 'text/plain', '批处理脚本'],
  cmd: ['code', 'text/plain', '批处理脚本'],
  ps1: ['code', 'text/plain', 'PowerShell 脚本'],
  sql: ['code', 'application/sql', 'SQL 脚本'],
  r: ['code', 'text/x-r', 'R 脚本'],
  swift: ['code', 'text/x-swift', 'Swift 源码'],
  kt: ['code', 'text/x-kotlin', 'Kotlin 源码'],
  dart: ['code', 'text/x-dart', 'Dart 源码'],
  lua: ['code', 'text/x-lua', 'Lua 脚本'],
  srt: ['text', 'text/plain', '字幕文件'],
  ass: ['text', 'text/plain', '字幕文件'],
  vtt: ['text', 'text/plain', '字幕文件'],

  // 压缩包与安装包
  zip: ['archive', 'application/zip', 'ZIP 压缩包'],
  rar: ['archive', 'application/x-rar-compressed', 'RAR 压缩包'],
  '7z': ['archive', 'application/x-7z-compressed', '7z 压缩包'],
  tar: ['archive', 'application/x-tar', 'TAR 归档'],
  gz: ['archive', 'application/gzip', 'GZ 压缩包'],
  tgz: ['archive', 'application/gzip', '压缩包'],
  bz2: ['archive', 'application/x-bzip2', '压缩包'],
  xz: ['archive', 'application/x-xz', '压缩包'],
  zst: ['archive', 'application/zstd', '压缩包'],
  cab: ['archive', 'application/vnd.ms-cab-compressed', 'CAB 压缩包'],
  iso: ['archive', 'application/x-iso9660-image', '光盘镜像'],

  exe: ['app', 'application/vnd.microsoft.portable-executable', 'Windows 程序'],
  msi: ['app', 'application/x-msi', '安装包'],
  apk: ['app', 'application/vnd.android.package-archive', '安卓安装包'],
  dmg: ['app', 'application/x-apple-diskimage', 'Mac 镜像'],
  deb: ['app', 'application/vnd.debian.binary-package', 'Deb 安装包'],
  rpm: ['app', 'application/x-rpm', 'RPM 安装包'],

  // 设计 / 工程
  psd: ['other', 'image/vnd.adobe.photoshop', 'PSD 源文件'],
  ai: ['other', 'application/postscript', 'AI 矢量源文件'],
  sketch: ['other', 'application/x-sketch', 'Sketch 源文件'],
  fig: ['other', 'application/octet-stream', 'Figma 文件'],
  xd: ['other', 'application/octet-stream', 'XD 设计稿'],
  dwg: ['other', 'application/acad', 'CAD 图纸'],
  dxf: ['other', 'application/dxf', 'CAD 交换图'],
  dwf: ['other', 'model/vnd.dwf', 'DWF 图纸'],
  step: ['other', 'application/step', '3D 模型'],
  stp: ['other', 'application/step', '3D 模型'],
  stl: ['other', 'model/stl', '3D 模型'],
  obj: ['other', 'model/obj', '3D 模型'],
  blend: ['other', 'application/x-blender', 'Blender 工程'],
  skp: ['other', 'application/x-sketchup', '草图大师模型'],
  prn: ['other', 'application/octet-stream', '打印文件'],
  prproj: ['other', 'application/octet-stream', 'PR 工程'],
  aep: ['other', 'application/octet-stream', 'AE 工程'],
  cdr: ['other', 'application/coreldraw', 'CDR 矢量文件'],
  eps: ['other', 'application/postscript', 'EPS 矢量图'],
  raw: ['image', 'image/x-dcraw', 'RAW 照片'],

  // 数据与其他
  db: ['other', 'application/octet-stream', '数据库文件'],
  sqlite: ['other', 'application/x-sqlite3', 'SQLite 数据库'],
  bak: ['archive', 'application/octet-stream', '备份文件'],
  key: ['other', 'application/octet-stream', '密钥文件'],
  pem: ['code', 'application/x-pem-file', '证书文件'],
  crt: ['other', 'application/x-x509-ca-cert', '证书文件'],
  cer: ['other', 'application/x-x509-ca-cert', '证书文件'],
  pfx: ['other', 'application/x-pkcs12', '证书文件'],
  torrent: ['other', 'application/x-bittorrent', '种子文件'],
  epub: ['other', 'application/epub+zip', '电子书'],
  mobi: ['other', 'application/x-mobipocket-ebook', '电子书'],
  chm: ['other', 'application/vnd.ms-htmlhelp', 'CHM 帮助文档'],
};

// 浏览器安全可播放/内嵌的 MIME 白名单（防止 svg/html 直接内嵌引发脚本执行风险时做相应处理）
const PREVIEW_BY_CATEGORY = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  pdf: 'pdf',
  text: 'text',
  code: 'text',
};

function getExtension(filename) {
  const base = String(filename || '').split(/[\\/]/).pop() || '';
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  const ext = base.slice(idx + 1).toLowerCase();
  return ext.length > 12 ? '' : ext;
}

function inferMimeFromExt(ext, fallback) {
  if (EXT_MAP[ext] && EXT_MAP[ext][1]) {
    // 部分映射中的自定义 MIME 修正为更通用的 MIME，避免浏览器无法播放或解析
    return EXT_MAP[ext][1];
  }
  return fallback || 'application/octet-stream';
}

function classifyFile(filename, mimeHint = '') {
  const ext = getExtension(filename);
  let entry = EXT_MAP[ext];
  const cleanMime = String(mimeHint || '').split(';')[0].trim().toLowerCase();

  let category;
  let label;
  if (entry) {
    [category, , label] = entry;
  } else if (cleanMime.startsWith('image/')) {
    category = 'image';
    label = '图片';
  } else if (cleanMime.startsWith('video/')) {
    category = 'video';
    label = '视频';
  } else if (cleanMime.startsWith('audio/')) {
    category = 'audio';
    label = '音频';
  } else if (cleanMime === 'application/pdf') {
    category = 'pdf';
    label = 'PDF 文档';
  } else if (cleanMime.startsWith('text/') || cleanMime === 'application/json' || cleanMime === 'application/xml') {
    category = cleanMime === 'text/plain' ? 'text' : 'code';
    label = cleanMime === 'text/plain' ? '文本文档' : '代码文件';
  } else {
    category = 'other';
    label = ext ? `${ext.toUpperCase()} 文件` : '未知文件';
  }

  // OFD 浏览器无法原生预览，归入 none
  let previewType = PREVIEW_BY_CATEGORY[category] || 'none';
  if (ext === 'ofd') previewType = 'none';
  // SVG 可预览但按图片内嵌 img 加载不会执行脚本（img 标签隔离），安全
  if (category === 'image' && (ext === 'heic' || ext === 'heif' || ext === 'tif' || ext === 'tiff' || ext === 'raw' || ext === 'avif')) {
    // AVIF 现代浏览器支持；HEIC/TIFF/RAW 多数浏览器不支持直接渲染，仍尝试 img 加载并在 onerror 时提示下载
    previewType = 'image';
  }

  let extLabel = (ext || 'FILE').toUpperCase();
  if (extLabel.length > 4) extLabel = extLabel.slice(0, 4);

  // 前端筛选分组
  let group = 'other';
  if (category === 'image') group = 'image';
  else if (['pdf', 'word', 'excel', 'ppt', 'text', 'code'].includes(category)) group = 'doc';
  else if (category === 'video' || category === 'audio') group = 'media';
  else if (category === 'archive') group = 'archive';

  return {
    ext,
    mime: inferMimeFromExt(ext, cleanMime || undefined),
    category,
    previewType,
    label,
    extLabel,
    group,
  };
}

module.exports = { classifyFile, getExtension, EXT_MAP };
