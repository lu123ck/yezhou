const unknownFormat = '未能从文件头识别音视频格式。';

function frameAt(bytes: Uint8Array, p: number) {
  if (p + 7 > bytes.length || bytes[p] !== 0xff) return;
  const b = bytes[p + 1], c = bytes[p + 2], d = bytes[p + 3];
  // ADTS 的 layer 为 00，不是 MPEG Audio Layer III 的 01。
  if ((b & 0xf6) === 0xf0) {
    const rate = (c >> 2) & 15;
    const size = ((d & 3) << 11) | (bytes[p + 4] << 3) | (bytes[p + 5] >> 5);
    if (rate < 13 && size > (b & 1 ? 7 : 9)) return { format:'aac', rate, size };
    return;
  }
  const version = (b >> 3) & 3;
  if ((b & 0xe6) !== 0xe2 || version === 1 || (d & 3) === 2) return;
  const mpeg1 = version === 3;
  const kbps = (mpeg1 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]
    : [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[c >> 4];
  const rate = [44100,48000,32000][(c >> 2) & 3] / (mpeg1 ? 1 : version === 2 ? 2 : 4);
  if (!kbps || !rate) return;
  const size = Math.floor((mpeg1 ? 144000 : 72000) * kbps / rate) + ((c >> 1) & 1);
  return { format:'mp3', rate, size };
}

function audioFrames(bytes: Uint8Array, total: number, tagged: boolean) {
  let p = 0;
  if (tagged) {
    // 只跳过声明的 ID3v2 标签，不在封面、文本或其他数据中搜索同步字。
    const version = bytes[3], size = bytes.subarray(6,10);
    if (size.length !== 4 || ![2,3,4].includes(version) || bytes[4] === 255 || size.some(n => n > 127)) return;
    p = 10 + size.reduce((n, b) => n * 128 + b, 0);
    if (version === 4 && (bytes[5] & 16)) p += 10;
  }
  const first = frameAt(bytes, p);
  if (!first) return;
  const next = p + first.size;
  if (next === total) return first.format;
  const second = frameAt(bytes, next);
  if (second && second.format === first.format && second.rate === first.rate && next + second.size <= total) return first.format;
}

// 格式判别依据为文件头中的容器标识或音频帧结构。
export async function detectMediaFormat(data: Blob, kind: 'audio' | 'video' | 'media'): Promise<string> {
  let head: Uint8Array;
  try { head = new Uint8Array(await data.slice(0, 65536).arrayBuffer()); }
  catch { throw new Error(unknownFormat); }
  const text = String.fromCharCode(...head.subarray(0, 320));
  const view = new DataView(head.buffer);
  const audio = kind !== 'video', video = kind !== 'audio';
  if (audio) {
    if (head.length >= 44 && text.startsWith('RIFF') && text.startsWith('WAVEfmt ', 8)) {
      const fmt = view.getUint32(16,true);
      if ([16,18,40].includes(fmt) && head.length >= 28 + fmt && view.getUint16(20,true)
        && view.getUint16(22,true) && view.getUint32(24,true)) return 'wav';
    }
    // FLAC 的首个元数据块必须是 34 字节的 STREAMINFO。
    if (head.length >= 42 && text.startsWith('fLaC') && (view.getUint32(4) & 0x7fffffff) === 34
      && view.getUint16(8) >= 16 && view.getUint16(10) >= view.getUint16(8) && view.getUint32(18) >>> 12) return 'flac';
    const format = audioFrames(head, data.size, text.startsWith('ID3'));
    if (format) return format;
  }
  if (text.startsWith('OggS\0\x02') && head[26] > 0) {
    const packet = 27 + head[26];
    if (packet + head[27] <= head.length) {
      if (audio && head[27] >= 19 && text.startsWith('OpusHead', packet)) return 'opus';
      if (audio && head[27] >= 30 && text.startsWith('\x01vorbis', packet)) return 'ogg';
      if (video && head[27] >= 42 && text.startsWith('\x80theora', packet)) return 'ogv';
    }
  }
  // 仅在常见的短 EBML 头内核对 DocType，值为 webm 时识别为 WebM。
  if (text.startsWith('\x1a\x45\xdf\xa3') && head[4] >= 0x80 && head[4] < 0xff) {
    const end = 5 + (head[4] & 127);
    for (let p = 5; end <= head.length && p + 3 <= end;) {
      // 常见 EBML 头字段为两字节 ID、一字节长度；不在其他字段内容中搜索。
      if (head[p] !== 0x42 || head[p+2] < 0x80 || head[p+2] === 0xff) break;
      const next = p + 3 + (head[p+2] & 127);
      if (next > end) break;
      if (head[p+1] === 0x82) {
        if (text.slice(p+3,next) === 'webm') return 'webm';
        break;
      }
      p = next;
    }
  }
  if (text.startsWith('ftyp', 4)) {
    const size = view.getUint32(0), brand = text.slice(8,12);
    if (size >= 16 && size <= text.length && size % 4 === 0) {
      if (audio && (brand === 'M4A ' || brand === 'M4B ')) return brand.trim().toLowerCase();
      if (video && brand === 'M4V ') return 'm4v';
      if (brand === 'qt  ') return 'mov';
      if (['mp41','mp42','avc1'].includes(brand)) return 'mp4';
      // 通用 ISO 品牌按明确的兼容品牌识别格式。
      if (brand === 'isom' || brand === 'iso2') {
        for (let p = 16; p < size; p += 4) if (['mp41','mp42','avc1'].includes(text.slice(p,p+4))) return 'mp4';
      }
    }
  }
  throw new Error(unknownFormat);
}
