// 의존성 없는 ZIP 쓰기·읽기. 보고서(DOCX·PPTX)를 만들 때 쓰고, 읽기는 시험에서 만든 파일을 열어 볼 때 쓴다.
//  - 파일 이름은 UTF-8 로 쓰고 그 사실을 표시한다(범용 비트 11)
//  - deflate 로 압축하고, 줄어들지 않으면 그대로 저장한다
import zlib from 'node:zlib';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const FLAG_UTF8 = 0x0800;
const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = MAX_U32;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ MAX_U32) >>> 0;
}

// ZIP 의 날짜·시각(MS-DOS 형식, 2초 단위, 1980~2107년)
function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** entries: [{ name, data: Buffer, mtime?: Date }] → ZIP 파일 내용(Buffer) */
export function zipToBuffer(entries, { level = 6 } = {}) {
  const chunks = [];
  const central = [];
  const seen = new Set();
  let offset = 0;
  for (const entry of entries) {
    if (typeof entry.name !== 'string' || !entry.name || entry.name.startsWith('/') || entry.name.includes('\\') || entry.name.split('/').some((p) => p === '' || p === '.' || p === '..')) {
      throw new Error(`묶음 안 경로가 올바르지 않습니다: ${entry.name}`);
    }
    const key = entry.name.toLowerCase();
    if (seen.has(key)) throw new Error(`같은 이름이 두 번 있습니다: ${entry.name}`);
    seen.add(key);
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(raw);
    let method = 0;
    let packed = raw;
    const deflated = zlib.deflateRawSync(raw, { level });
    if (deflated.length < raw.length) {
      method = 8;
      packed = deflated;
    }
    if (offset > MAX_U32 || packed.length > MAX_U32) throw new Error('4GB 를 넘는 묶음은 만들지 않습니다');
    const { time, date } = dosDateTime(entry.mtime);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(SIG_LOCAL, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(FLAG_UTF8, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(name.length, 26);
    central.push({ name, method, time, date, crc, packed: packed.length, size: raw.length, offset });
    chunks.push(header, name, packed);
    offset += header.length + name.length + packed.length;
  }
  if (central.length >= MAX_U16) throw new Error('항목이 너무 많습니다');
  const start = offset;
  for (const c of central) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(SIG_CENTRAL, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(FLAG_UTF8, 8);
    header.writeUInt16LE(c.method, 10);
    header.writeUInt16LE(c.time, 12);
    header.writeUInt16LE(c.date, 14);
    header.writeUInt32LE(c.crc, 16);
    header.writeUInt32LE(c.packed, 20);
    header.writeUInt32LE(c.size, 24);
    header.writeUInt16LE(c.name.length, 28);
    header.writeUInt32LE(c.offset, 42);
    chunks.push(header, c.name);
    offset += header.length + c.name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(SIG_END, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - start, 12);
  end.writeUInt32LE(start, 16);
  chunks.push(end);
  return Buffer.concat(chunks);
}

/**
 * ZIP 안의 파일들: { 이름: Buffer } (시험·점검용, 배포판을 만들 때 Node.js 공식 zip 에서 몇 파일을 꺼낼 때도 쓴다).
 * ZIP64·암호화는 읽지 않는다. only 를 주면 그 이름만 푼다.
 * @param {Buffer} buf
 * @param {{only?: (name: string) => boolean}} [opts]
 */
export function unzip(buf, { only } = {}) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - MAX_U16); i--) {
    if (buf.readUInt32LE(i) === SIG_END) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('ZIP 파일이 아닙니다');
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== SIG_CENTRAL) throw new Error('중앙 디렉터리가 손상됐습니다');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const packedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const at = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    if (only && !only(name)) {
      p += 46 + nameLen + extraLen + commentLen;
      continue;
    }
    if (buf.readUInt16LE(p + 8) & 0x0001) throw new Error(`${name}: 암호화된 항목은 읽지 않습니다`);
    if (packedSize === MAX_U32 || size === MAX_U32 || at === MAX_U32) throw new Error(`${name}: ZIP64 항목은 읽지 않습니다`);
    const from = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const packed = buf.subarray(from, from + packedSize);
    const data = method === 8 ? zlib.inflateRawSync(packed, { maxOutputLength: Math.max(size, 1) }) : Buffer.from(packed);
    if (data.length !== size || crc32(data) !== crc) throw new Error(`${name}: 내용이 손상됐습니다`);
    out[name] = data;
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
