const {constants, createWriteStream} = require('node:fs');
const fs = require('node:fs/promises');
const {createHash} = require('node:crypto');
const path = require('node:path');
const {Readable,compose} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const {promisify} = require('node:util');
const {createGzip, createGunzip, gunzip} = require('node:zlib');
const {samePath} = require('./path-boundary.cjs');
const {createOperationCache} = require('./operation-cache.cjs');
const {createJSON, projectDirectory, publishNewFile} = require('./project-store.cjs');

const maxBytes = 512 * 1024 * 1024;
const compressionMinimum = 256 * 1024;
const expand = promisify(gunzip);
const archiveStart = Buffer.from('{\n  "format": "flowrium-codex-source",\n  "version": 1,\n  "observedAt": "');
const archiveTimeEnd = archiveStart.length + 24;
const archiveBodyStart = archiveTimeEnd + 3;
const sharedArchiveStart = Buffer.from('{\n  "format": "flowrium-codex-source",\n  "version": 2,\n');
const archiveName = /^[a-f0-9]{64}\.json$/;

async function openFile(file, limit = maxBytes) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || !samePath(await fs.realpath(file),file)) throw Error('대화 원문 경로가 다른 위치를 가리킵니다.');
  if (!stat.isFile() || stat.size > limit)
    throw Object.assign(Error('대화 원문의 형식과 크기를 확인해 주세요.'),{code:'INVALID_ARCHIVE_FILE'});
  const handle = await fs.open(file,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const opened = await handle.stat();
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) {
      throw Error('대화 원문이 읽는 중 바뀌었습니다.');
    }
    return {handle,stat:opened};
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readFile(file, limit) {
  const {handle} = await openFile(file,limit);
  try { return await handle.readFile(); }
  finally { await handle.close(); }
}

async function readArchive(file) {
  try {
    return await readFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  // The logical .json reference is stable in all existing session revisions.
  // An earlier plain file becomes the preferred source when both copies exist.
  const packed = await readFile(file + '.gz');
  try {
    return await expand(packed, {maxOutputLength:maxBytes});
  } catch {
    throw Error('압축한 대화 원문의 형식과 크기를 확인해 주세요.');
  }
}

async function alreadySaved(file, expected) {
  let saved;
  try { saved = await readArchive(file); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (createHash('sha256').update(saved).digest('hex') !== expected) throw Error('보관한 대화 원문이 변경됐습니다.');
  return true;
}

async function syncFile(file) {
  const handle = await fs.open(file,'r+');
  try { await handle.sync(); } finally { await handle.close(); }
}

async function* normalizeGzipHeader(source) {
  let offset = 0;
  for await (const bytes of source) {
    // The gzip OS byte varies with the encoder build. Mark it as unspecified.
    if (offset <= 9 && offset + bytes.length > 9) bytes[9 - offset] = 255;
    offset += bytes.length;
    yield bytes;
  }
}

async function publishArchive(file, parts, size, verifyExisting, check) {
  const cache = await createOperationCache('.flowrium-archive-', path.dirname(file));
  const stage = path.join(cache.directory,'record.tmp');
  try {
    let target = file;
    if (size >= compressionMinimum) {
      await pipeline(Readable.from(parts), createGzip({level:3}), normalizeGzipHeader, createWriteStream(stage,{flags:'wx',mode:0o600}));
      if ((await fs.stat(stage)).size <= size * 0.9) target += '.gz';
      else await fs.unlink(stage);
    }
    if (target === file) await pipeline(Readable.from(parts), createWriteStream(stage,{flags:'wx',mode:0o600}));
    await syncFile(stage);
    check();
    try { await publishNewFile(stage,target); }
    catch (error) {
      if (error.code !== 'EEXIST' || !await verifyExisting()) throw error;
    }
  } finally {
    // Preserve a published archive if the operation has already completed.
    await cache.cleanup().catch(() => {});
  }
}

async function writeArchive(file, data, expected = path.basename(file,'.json')) {
  if (!Buffer.isBuffer(data) || data.length > maxBytes) throw Error('대화 원문의 형식과 크기를 확인해 주세요.');
  const verifyExisting = () => alreadySaved(file,expected);
  if (!await verifyExisting()) await publishArchive(file,[data],data.length,verifyExisting,()=>{});
}

function isArchiveTime(time) {
  return typeof time === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(time) &&
    Number.isFinite(Date.parse(time)) && new Date(time).toISOString() === time;
}

function archiveTime(data) {
  if (!data.subarray(0,archiveStart.length).equals(archiveStart) ||
      data.subarray(archiveTimeEnd,archiveBodyStart).toString() !== '",\n') return undefined;
  const time = data.subarray(archiveStart.length,archiveTimeEnd).toString();
  if (isArchiveTime(time)) return time;
}

async function matchingArchive(file, data, check, {legacySearch = false, sharedSize} = {}) {
  let archived;
  let compressed = false;
  try { archived = await openFile(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try { archived = await openFile(file+'.gz'); compressed = true; }
    catch (missing) {
      if (missing.code === 'ENOENT') return null;
      throw missing;
    }
  }
  const {handle,stat} = archived;
  let reader, stream;
  try {
    // Legacy archives are created with one gzip body. Its size trailer avoids
    // expanding archives of unrelated snapshots; the stream verifies any match.
    let size = stat.size;
    if (compressed) {
      if (legacySearch && stat.blocks === 0 && size > 0) return false;
      if (size < 18) return false;
      const trailer = Buffer.alloc(4);
      if ((await handle.read(trailer,0,trailer.length,size-trailer.length)).bytesRead !== trailer.length) return false;
      size = trailer.readUInt32LE();
    }
    if (size !== (sharedSize ?? data.length)) return false;
    const rawHash = createHash('sha256');
    let prefix = Buffer.alloc(0), checked = 0, timestamp;
    reader = handle.createReadStream({autoClose:false,start:0});
    stream = compressed ? compose(reader,createGunzip()) : reader;
    for await (let bytes of stream) {
      check();
      if (sharedSize !== undefined) {
        checked += bytes.length;
        if (checked > size) return false;
        rawHash.update(bytes);
        continue;
      }
      if (!timestamp) {
        if (prefix.length) bytes = Buffer.concat([prefix,bytes]);
        if (bytes.length < archiveBodyStart) { prefix = bytes; continue; }
        timestamp = archiveTime(bytes);
        if (!timestamp || !bytes.subarray(archiveTimeEnd).equals(data.subarray(archiveTimeEnd,bytes.length))) return false;
      } else if (!bytes.equals(data.subarray(checked,checked+bytes.length))) return false;
      rawHash.update(bytes);
      checked += bytes.length;
    }
    if (checked !== size || rawHash.digest('hex') !== path.basename(file,'.json')) return false;
    const current = await fs.lstat(compressed ? file+'.gz' : file);
    if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino ||
        current.size !== stat.size || current.mtimeMs !== stat.mtimeMs) return false;
    if (sharedSize !== undefined) return true;
    return {observedAt:timestamp, file:path.basename(file)};
  } finally {
    stream?.destroy();
    reader?.destroy();
    await handle.close();
  }
}

async function findLegacyArchive(directory, data, check) {
  const names = new Set();
  for (const name of await fs.readdir(directory,{withFileTypes:true})) {
    if (!name.isFile()) continue;
    const logical = name.name.replace(/\.gz$/,'');
    if (archiveName.test(logical)) names.add(logical);
  }
  for (const name of [...names].sort()) {
    check();
    try {
      const found = await matchingArchive(path.join(directory,name),data,check,{legacySearch:true});
      if (found) return found;
    } catch (error) {
      // A candidate that cannot be verified is never reused or modified.
      if (!['INVALID_ARCHIVE_FILE','Z_DATA_ERROR','Z_BUF_ERROR','ENOENT','EACCES','EPERM','EBUSY'].includes(error.code)) throw error;
    }
  }
}

async function saveSharedArchive(directory, data, check = ()=>{}) {
  if (!Buffer.isBuffer(data) || data.length > maxBytes) throw Error('대화 원문의 형식과 크기를 확인해 주세요.');
  if (!archiveTime(data)) throw Error('대화 원문의 보관 시각을 확인해 주세요.');
  // Store only source data in newly archived snapshots. The observation time
  // varies by device, while the imported session already records its own time.
  const body = data.subarray(archiveBodyStart);
  const sharedSize = sharedArchiveStart.length + body.length;
  const sharedHash = createHash('sha256').update(sharedArchiveStart).update(body).digest('hex');
  const sharedFile = path.join(directory,sharedHash+'.json');
  const verifyShared = async () => {
    const saved = await matchingArchive(sharedFile,data,check,{sharedSize});
    if (saved === false) throw Error('보관한 대화 원문이 변경됐습니다.');
    return Boolean(saved);
  };
  check();
  if (await verifyShared()) { check(); return sharedFile; }

  // A v1 pointer can restore the original filename and true observation
  // time after a partial copy. Only existing v1 records need this index.
  // The synchronization digest only incorporates part of the raw thread
  // metadata. Original reuse requires the entire archive except its own clock.
  const digest = createHash('sha256').update(data.subarray(0,archiveStart.length)).update(data.subarray(archiveTimeEnd)).digest('hex');
  const index = path.join(directory,'.archive-reuse-v1');
  const pointer = path.join(index,digest+'.json');
  const readPointer = async () => {
    try { return JSON.parse((await readFile(pointer,1024)).toString()); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  check();
  let match = await readPointer();
  if (!match) {
    const previous = await findLegacyArchive(directory,data,check);
    if (!previous) {
      check();
      await publishArchive(sharedFile,[sharedArchiveStart,body],sharedSize,verifyShared,check);
      check();
      return sharedFile;
    }
    match = {version:1,...previous};
    check();
    await projectDirectory(index);
    try { await createJSON(pointer,match,{maxBytes:1024}); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      match = await readPointer();
    }
    if (previous && match?.version === 1 && match.file === previous.file && match.observedAt === previous.observedAt) {
      check();
      return path.join(directory,previous.file);
    }
  }
  if (match?.version !== 1 || typeof match.file !== 'string' || !archiveName.test(match.file) ||
      !isArchiveTime(match.observedAt)) {
    throw Error('보관한 대화 원문의 연결 정보를 확인해 주세요.');
  }
  const parts = [archiveStart,Buffer.from(match.observedAt),data.subarray(archiveTimeEnd)];
  const expected = createHash('sha256');
  for (const part of parts) expected.update(part);
  if (expected.digest('hex')+'.json' !== match.file) {
    throw Error('보관한 대화 원문의 검증값이 다릅니다.');
  }
  const file = path.join(directory,match.file);
  const verifyExisting = async () => {
    const saved = await matchingArchive(file,data,check);
    if (saved === false) throw Error('보관한 대화 원문이 변경됐습니다.');
    return Boolean(saved);
  };
  check();
  if (!await verifyExisting()) await publishArchive(file,parts,data.length,verifyExisting,check);
  check();
  return file;
}

module.exports = {readArchive, writeArchive, saveSharedArchive};
