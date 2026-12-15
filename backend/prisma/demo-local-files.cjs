// Windows-local demo initialization only. Never write plaintext login credentials to disk.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdir, lstat, realpath, open, unlink } = require('node:fs/promises');
const { join, resolve, dirname, isAbsolute } = require('node:path');

function coded(code) { return Object.assign(new Error(code), { code }); }
function normalized(path) { return process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path); }
async function checkedDirectory(path) {
  assert.ok(isAbsolute(path));
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || normalized(await realpath(path)) !== normalized(path)) throw coded('DEMO_DIRECTORY_REFUSED');
}
async function absent(file) {
  try { await lstat(file); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw coded('DEMO_CREDENTIAL_FILE_EXISTS');
}
function protectWindowsCredentials(json) {
  if (process.platform !== 'win32') throw coded('DEMO_WINDOWS_REQUIRED');
  // Windows DPAPI, CurrentUser. The only input is stdin, not arguments or an environment variable.
  // Verify the encryption/decryption round trip inside the subprocess without returning plaintext.
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '$plain = [Console]::In.ReadToEnd()',
    '$secure = ConvertTo-SecureString -String $plain -AsPlainText -Force',
    '$cipher = ConvertFrom-SecureString -SecureString $secure',
    '$credential = [System.Management.Automation.PSCredential]::new(\'demo\', (ConvertTo-SecureString -String $cipher))',
    '$check = $credential.GetNetworkCredential().Password',
    "if ($check -cne $plain) { throw 'DPAPI round trip failed' }",
    '[Console]::Out.Write($cipher)',
  ].join('; ');
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !isAbsolute(systemRoot)) throw coded('DEMO_WINDOWS_REQUIRED');
  const exe = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    input: json, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024,
  });
  const ciphertext = result.stdout?.trim();
  if (result.error || result.status !== 0 || !ciphertext || !/^01000000d08c9ddf[0-9a-f]+$/i.test(ciphertext)) throw coded('DEMO_CREDENTIAL_PROTECTION_FAILED');
  return ciphertext;
}

// The application storage uses exclusive file creation; only files this attempt successfully
// creates are journaled. Never delete a pre-existing file or recursively delete shared storage.
function createDemoFileJournal({ attachmentRoot, credentialFile, storage, plan, credentials, key, protect = protectWindowsCredentials }) {
  assert.ok(isAbsolute(attachmentRoot) && isAbsolute(credentialFile));
  const written = [];
  let credentialCreated = false;
  let credentialIdentity;
  const sameFile = (a, b) => a && b.isFile() && !b.isSymbolicLink() && a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;
  const byId = new Map(plan.tables.Attachment.map(a => [a.id, a]));
  async function preflight() {
    await checkedDirectory(dirname(credentialFile));
    await absent(credentialFile);
    // Refuse all collisions before attempting inserts. Existing unrelated files stay untouched.
    for (const attachment of byId.values()) {
      const file = join(attachmentRoot, attachment.hospitalId, `${attachment.id}.bin`);
      try { await lstat(file); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      throw coded('DEMO_ATTACHMENT_EXISTS');
    }
  }
  async function write(hospitalId, id, bytes, encryptionKey) {
    const attachment = byId.get(id);
    assert.ok(attachment && attachment.hospitalId === hospitalId && encryptionKey === key && !written.some(r => r.attachment.id === id));
    await storage.write(hospitalId, id, bytes, encryptionKey);
    const file = join(attachmentRoot, hospitalId, `${id}.bin`);
    written.push({ attachment, identity: await lstat(file) });
  }
  async function prepareCommit() {
    assert.equal(written.length, byId.size);
    for (const { attachment } of written) {
      const bytes = await storage.read(attachment, key, attachment.sha256);
      assert.equal(bytes.length, attachment.sizeBytes);
    }
    const payload = JSON.stringify({ format: 1, createdAt: new Date().toISOString(),
      accounts: credentials.map(({ email, role, hospitalId, password }) => ({ email, role, hospitalId, password })) });
    const ciphertext = protect(payload);
    // Protect also accepts a test double in disposable tests, never in the local CLI.
    if (typeof ciphertext !== 'string' || !ciphertext || ciphertext.includes('"password"')) throw coded('DEMO_CREDENTIAL_PROTECTION_FAILED');
    await checkedDirectory(dirname(credentialFile));
    const file = await open(credentialFile, 'wx', 0o600);
    credentialCreated = true;
    try { credentialIdentity = await file.stat(); await file.writeFile(ciphertext + '\n', 'utf8'); await file.sync(); }
    finally { await file.close(); }
  }
  async function rollback() {
    let failed = false;
    // Only invoked after a confirmed database rollback BEFORE a COMMIT attempt.
    // Check directories again to avoid following a replaced parent/junction.
    for (const { attachment, identity } of written) {
      try {
        const parent = join(attachmentRoot, attachment.hospitalId);
        if (normalized(await realpath(parent)) !== normalized(parent)) throw coded('DEMO_DIRECTORY_REFUSED');
        const file = join(parent, `${attachment.id}.bin`);
        const info = await lstat(file);
        if (!sameFile(identity, info)) throw coded('DEMO_DIRECTORY_REFUSED');
        await unlink(file);
      } catch { failed = true; }
    }
    if (credentialCreated) try {
      if (normalized(await realpath(dirname(credentialFile))) !== normalized(dirname(credentialFile))) throw coded('DEMO_DIRECTORY_REFUSED');
      const info = await lstat(credentialFile);
      if (!sameFile(credentialIdentity, info)) throw coded('DEMO_DIRECTORY_REFUSED');
      await unlink(credentialFile);
    } catch { failed = true; }
    if (failed) throw coded('DEMO_FILE_CLEANUP_FAILED');
  }
  return { preflight, write, prepareCommit, rollback };
}
module.exports = { createDemoFileJournal, protectWindowsCredentials };
