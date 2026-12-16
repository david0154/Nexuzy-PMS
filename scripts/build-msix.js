// Builds an unsigned x64 MSIX package for the Microsoft Store.
//
// The package contains the same Windows payload as the setup installer, a
// small launcher (NexuzyPMS.exe), AppxManifest.xml, the required PNG logos,
// AppxBlockMap.xml and [Content_Types].xml. Files are stored (not compressed),
// so the block map has a plain SHA-256 for each 64 KB block.
//
// The Microsoft Store re-signs MSIX packages after certification, so no code
// signing certificate is needed to submit. Windows only installs an MSIX
// outside the Store when it is signed.
//
// Identity values:
//   Publisher: CN=E54B8D03-46C8-49AA-A112-DA02AE06EB8D  (Partner Center)
//   Publisher display name: Nexuzy Lab
//   Display name: Nexuzy PMS
//   Package/Identity/Name below must match the name reserved in Partner Center.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const version = String(pkg.version || '1.3.6');
const version4 = /^\d+\.\d+\.\d+\.\d+$/.test(version) ? version : `${version}.0`;

const IDENTITY_NAME = process.env.MSIX_IDENTITY_NAME || 'NexuzyLab.NexuzyPMS';
const PUBLISHER = process.env.MSIX_PUBLISHER || 'CN=E54B8D03-46C8-49AA-A112-DA02AE06EB8D';
const PUBLISHER_DISPLAY_NAME = process.env.MSIX_PUBLISHER_NAME || 'Nexuzy Lab';
const DISPLAY_NAME = process.env.MSIX_DISPLAY_NAME || 'Nexuzy PMS';

const payloadDir = path.join(root, 'installer', 'build', 'payload');
const msixDir = path.join(root, 'dist', 'msix');
const workDir = path.join(root, 'installer', 'msix');
const assetsDir = path.join(workDir, 'Assets');
const launcherExe = path.join(workDir, 'NexuzyPMS.exe');
const outputPath = path.join(msixDir, `Nexuzy-PMS-${version}-x64.msix`);

function fail(message) {
  console.error(`MSIX build failed: ${message}`);
  process.exit(1);
}

if (!fs.existsSync(path.join(payloadDir, 'node', 'node.exe'))) {
  fail('Windows payload is missing. Run "npm run build:installers" first.');
}

fs.mkdirSync(msixDir, { recursive: true });
fs.mkdirSync(workDir, { recursive: true });

// 1. Build the launcher .exe with the .NET Framework C# compiler that is part
// of Windows. It starts the bundled node.exe with scripts/launch.js, hidden.
const cscCandidates = [
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
];
const csc = cscCandidates.find(candidate => fs.existsSync(candidate));
if (!csc) fail('C# compiler (csc.exe) was not found. It is part of Windows .NET Framework 4.x.');
const iconPath = fs.existsSync(path.join(root, 'public', 'nexuzy.ico'))
  ? path.join(root, 'public', 'nexuzy.ico')
  : path.join(payloadDir, 'nexuzy.ico');
const compile = spawnSync(csc, [
  '/nologo', '/target:winexe', '/optimize+',
  `/out:${launcherExe}`,
  ...(fs.existsSync(iconPath) ? [`/win32icon:${iconPath}`] : []),
  path.join(workDir, 'launcher.cs')
], { encoding: 'utf8' });
if (compile.status !== 0 || !fs.existsSync(launcherExe)) {
  fail(`Launcher compile failed: ${compile.stdout || compile.stderr || 'unknown error'}`);
}
console.log('✓ Built NexuzyPMS.exe launcher');

// 2. Make the required logo PNGs from the Nexuzy logo.
const logoSource = path.join(root, 'public', 'logo.png');
const assetScript = path.join(root, 'scripts', 'make-msix-assets.ps1');
const assets = spawnSync('powershell.exe', [
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', assetScript,
  '-Source', logoSource, '-OutDir', assetsDir
], { encoding: 'utf8' });
if (assets.status !== 0) fail(`Logo creation failed: ${assets.stdout || assets.stderr}`);
for (const name of ['Square44x44Logo.png', 'Square150x150Logo.png', 'StoreLogo.png']) {
  if (!fs.existsSync(path.join(assetsDir, name))) fail(`Logo file is missing: ${name}`);
}
console.log('✓ Created MSIX logo files');

// 3. Manifest. No arguments are needed because NexuzyPMS.exe starts the app.
function xmlEscape(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
  }[ch]));
}
const manifest = `<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">
  <Identity Name="${xmlEscape(IDENTITY_NAME)}" Publisher="${xmlEscape(PUBLISHER)}" Version="${xmlEscape(version4)}" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>${xmlEscape(DISPLAY_NAME)}</DisplayName>
    <PublisherDisplayName>${xmlEscape(PUBLISHER_DISPLAY_NAME)}</PublisherDisplayName>
    <Logo>Assets\\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.22621.0" />
  </Dependencies>
  <Resources>
    <Resource Language="en-us" />
  </Resources>
  <Applications>
    <Application Id="NexuzyPMS" Executable="NexuzyPMS.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="${xmlEscape(DISPLAY_NAME)}" Description="Nexuzy PMS hotel management system" BackgroundColor="#0F172A" Square150x150Logo="Assets\\Square150x150Logo.png" Square44x44Logo="Assets\\Square44x44Logo.png" />
    </Application>
  </Applications>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
`;

// 4. Collect every file. Payload data, backups, databases and env files are
// never part of a package.
const SKIP_NAMES = new Set(['data', 'backups', 'node_modules_bak', '.env', '.env.local', '.git']);
const entries = [];
function addEntry(name, data) {
  entries.push({ name: name.replace(/\\/g, '/'), data });
}
function walk(dir, relative) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, item.name);
    const rel = relative ? `${relative}/${item.name}` : item.name;
    if (SKIP_NAMES.has(item.name)) continue;
    if (item.name.endsWith('.db') || item.name.endsWith('.db-wal') || item.name.endsWith('.db-shm')) continue;
    if (item.isDirectory()) {
      if (relative === '' && item.name === 'data') continue;
      walk(abs, rel);
    } else if (item.isFile()) {
      addEntry(rel, fs.readFileSync(abs));
    }
  }
}
walk(payloadDir, '');
if (entries.some(entry => entry.name === 'NexuzyPMS.exe')) fail('Payload already has a NexuzyPMS.exe file.');
addEntry('NexuzyPMS.exe', fs.readFileSync(launcherExe));
for (const name of fs.readdirSync(assetsDir)) {
  addEntry(`Assets/${name}`, fs.readFileSync(path.join(assetsDir, name)));
}
addEntry('AppxManifest.xml', Buffer.from(manifest, 'utf8'));

// 5. Block map: one SHA-256 per 64 KiB plain block. Stored entries carry no
// compressed "Size" attribute.
const BLOCK = 65536;
const sha256base64 = data => crypto.createHash('sha256').update(data).digest('base64');
const blockXml = ['<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
  '<BlockMap xmlns="http://schemas.microsoft.com/appx/2010/blockmap" HashMethod="http://www.w3.org/2001/04/xmlenc#sha256">'];
for (const entry of entries) {
  const nameWin = entry.name.replace(/\//g, '\\');
  const nameLength = Buffer.byteLength(nameWin, 'utf8');
  const lfhSize = 30 + nameLength;
  if (entry.data.length === 0) {
    blockXml.push(`  <File Name="${xmlEscape(nameWin)}" Size="0" LfhSize="${lfhSize}"/>`);
    continue;
  }
  blockXml.push(`  <File Name="${xmlEscape(nameWin)}" Size="${entry.data.length}" LfhSize="${lfhSize}">`);
  for (let offset = 0; offset < entry.data.length; offset += BLOCK) {
    const piece = entry.data.subarray(offset, Math.min(offset + BLOCK, entry.data.length));
    blockXml.push(`    <Block Hash="${sha256base64(piece)}"/>`);
  }
  blockXml.push('  </File>');
}
blockXml.push('</BlockMap>');
const blockMap = Buffer.from(blockXml.join('\n'), 'utf8');

// 6. Content types cover every extension used in the package.
const TYPE_BY_EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', ico: 'image/x-icon',
  xml: 'application/xml', html: 'text/html', htm: 'text/html', css: 'text/css',
  txt: 'text/plain', md: 'text/markdown', js: 'application/javascript', json: 'application/json'
};
const extensions = new Set();
const extensionless = [];
for (const entry of entries) {
  const base = entry.name.split('/').pop();
  const dot = base.lastIndexOf('.');
  if (dot <= 0) extensionless.push(entry.name);
  else extensions.add(base.slice(dot + 1).toLowerCase());
}
const typesXml = ['<?xml version="1.0" encoding="utf-8"?>',
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'];
for (const ext of [...extensions].sort()) {
  typesXml.push(`  <Default Extension="${xmlEscape(ext)}" ContentType="${TYPE_BY_EXT[ext] || 'application/octet-stream'}"/>`);
}
for (const name of extensionless) {
  typesXml.push(`  <Override PartName="/${xmlEscape(name)}" ContentType="application/octet-stream"/>`);
}
typesXml.push('  <Override PartName="/AppxManifest.xml" ContentType="application/vnd.ms-appx.manifest+xml"/>');
typesXml.push('  <Override PartName="/AppxBlockMap.xml" ContentType="application/vnd.ms-appx.blockmap+xml"/>');
typesXml.push('</Types>');
const contentTypes = Buffer.from(typesXml.join('\n'), 'utf8');

// 7. Write a ZIP with stored entries.
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c;
  }
  return table;
})();
function crc32(buffer) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buffer.length; i++) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
const zipEntries = [
  { name: '[Content_Types].xml', data: contentTypes },
  ...entries,
  { name: 'AppxBlockMap.xml', data: blockMap }
];
const localParts = [];
const centralParts = [];
let offset = 0;
for (const entry of zipEntries) {
  const nameBuf = Buffer.from(entry.name, 'utf8');
  const crc = crc32(entry.data);
  const size = entry.data.length;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);       // version needed
  local.writeUInt16LE(0x0800, 6);   // UTF-8 names
  local.writeUInt16LE(0, 8);        // stored
  local.writeUInt16LE(0, 10);       // time
  local.writeUInt16LE(0x21, 12);    // date 1980-01-01
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(size, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);
  localParts.push(local, nameBuf, entry.data);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);     // version made by
  central.writeUInt16LE(20, 6);     // version needed
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(0x21, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(size, 20);
  central.writeUInt32LE(size, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(offset, 42);
  centralParts.push(central, nameBuf);
  offset += local.length + nameBuf.length + size;
}
const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(0, 4);
eocd.writeUInt16LE(0, 6);
eocd.writeUInt16LE(zipEntries.length, 8);
eocd.writeUInt16LE(zipEntries.length, 10);
eocd.writeUInt32LE(centralSize, 12);
eocd.writeUInt32LE(offset, 16);
eocd.writeUInt16LE(0, 20);
const packageBuffer = Buffer.concat([...localParts, ...centralParts, eocd]);
if (packageBuffer.length > 0xFFFFFFFF || offset > 0xFFFFFFFF) {
  fail('The package is over 4 GB. ZIP64 support is needed.');
}
fs.writeFileSync(outputPath, packageBuffer);
const checksum = crypto.createHash('sha256').update(packageBuffer).digest('hex');
fs.writeFileSync(`${outputPath}.sha256`, `${checksum}  ${path.basename(outputPath)}\n`);

// 8. Self-check: read the ZIP back and verify every block-map hash.
const built = fs.readFileSync(outputPath);
let eocdPos = built.length - 22;
while (eocdPos >= 0 && built.readUInt32LE(eocdPos) !== 0x06054b50) eocdPos--;
if (eocdPos < 0) fail('Package self-check failed: end of ZIP not found.');
const zipCount = built.readUInt16LE(eocdPos + 10);
let zipPointer = built.readUInt32LE(eocdPos + 16);
const readBack = new Map();
for (let i = 0; i < zipCount; i++) {
  if (built.readUInt32LE(zipPointer) !== 0x02014b50) fail('Package self-check failed: bad central directory.');
  const size = built.readUInt32LE(zipPointer + 24);
  const nameLength = built.readUInt16LE(zipPointer + 28);
  const extraLength = built.readUInt16LE(zipPointer + 30);
  const commentLength = built.readUInt16LE(zipPointer + 32);
  const localOffset = built.readUInt32LE(zipPointer + 42);
  const name = built.subarray(zipPointer + 46, zipPointer + 46 + nameLength).toString('utf8');
  const localNameLength = built.readUInt16LE(localOffset + 26);
  const localExtraLength = built.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + localNameLength + localExtraLength;
  readBack.set(name, built.subarray(start, start + size));
  zipPointer += 46 + nameLength + extraLength + commentLength;
}
if (!readBack.has('AppxManifest.xml') || !readBack.has('AppxBlockMap.xml') || !readBack.has('[Content_Types].xml')) {
  fail('Package self-check failed: a required XML part is missing.');
}
const mapText = readBack.get('AppxBlockMap.xml').toString('utf8');
const fileRegex = /<File Name="([^"]+)" Size="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/File>)/g;
const unescapeXml = value => value
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
let match;
let checkedFiles = 0;
let checkedBlocks = 0;
while ((match = fileRegex.exec(mapText))) {
  checkedFiles++;
  const name = unescapeXml(match[1]).replace(/\\/g, '/');
  const expectedSize = Number(match[2]);
  const data = readBack.get(name);
  if (!data || data.length !== expectedSize) fail(`Package self-check failed: size mismatch for ${name}.`);
  const hashes = [...String(match[3] || '').matchAll(/Block Hash="([^"]+)"/g)].map(x => x[1]);
  const parts = [];
  for (let o = 0; o < data.length; o += BLOCK) {
    parts.push(crypto.createHash('sha256').update(data.subarray(o, Math.min(o + BLOCK, data.length))).digest('base64'));
  }
  if (parts.length !== hashes.length || parts.some((h, i) => h !== hashes[i])) {
    fail(`Package self-check failed: block hash mismatch for ${name}.`);
  }
  checkedBlocks += hashes.length;
}
if (checkedFiles < 1) fail('Package self-check failed: block map is empty.');

console.log(`✓ Built ${path.relative(root, outputPath)} (${(packageBuffer.length / 1024 / 1024).toFixed(1)} MB, ${zipEntries.length} files)`);
console.log(`✓ Block map self-check: ${checkedFiles} files, ${checkedBlocks} blocks`);
console.log(`✓ Identity: ${IDENTITY_NAME} | ${PUBLISHER} | v${version4}`);
console.log(`✓ SHA-256 ${checksum}`);
console.log('  Unsigned package: Microsoft Store re-signs it after certification.');
