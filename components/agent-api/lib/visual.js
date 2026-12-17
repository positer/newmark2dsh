import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { deflateSync } from 'node:zlib';

const MAX_BYTES = 8 * 1024 * 1024;
const fail = (code, message) => Object.assign(new Error(message), { code });
export async function requireVision(view, selection) {
  if (!view.attachments?.saveImages) throw fail('visual_store_unavailable', 'DSH attachment store is unavailable');
  const models = typeof view.llm.resolveModelInfo==='function'?[await view.llm.resolveModelInfo(selection.provider,selection.model)]:await view.llm.listModels(selection.provider);
  const model = Array.isArray(models) ? models.find(m => m?.provider === selection.provider && m?.id === selection.model) : undefined;
  if (!model?.inputModalities?.includes('image')) throw fail('visual_model_unavailable', 'The authorised model has no verified image input capability');
}
export async function admitImages(images, view, selection, signal) {
  if (!Array.isArray(images) || images.length > 4) throw fail('invalid_images', 'images must be an array of at most four uploads');
  if (!images.length) return [];
  await requireVision(view, selection);
  let bytes = 0;
  const inputs = images.map(image => {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(image?.mediaType) ||
      typeof image.data !== 'string' || image.data.length > Math.ceil(MAX_BYTES / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(image.data)) throw fail('invalid_images', 'Unsupported media type or invalid canonical base64');
    const data = Buffer.from(image.data, 'base64');
    bytes += data.length;
    if (!data.length || bytes > MAX_BYTES) throw fail('invalid_images', 'Image batch exceeds 8 MiB or is empty');
    return { data, mediaType: image.mediaType };
  });
  return storeImages(inputs, view, signal);
}

// Already admitted local captures need no base64 round trip or second model lookup.
async function storeImages(inputs, view, signal) {
  signal?.throwIfAborted();
  const refs = await view.attachments.saveImages(inputs);
  signal?.throwIfAborted();
  return refs.map(attachment => ({ type: 'image', attachment }));
}

// Hidden Win32 captures are uncompressed BMP; encode their pixels as PNG without
// adding an image library or mislabelling BMP bytes as an accepted image type.
function crc32(data) {
  let crc = -1;
  for (const byte of data) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ -1) >>> 0;
}
export function bmpToPng(data) {
  if (data.length < 54 || data.toString('ascii', 0, 2) !== 'BM') throw fail('invalid_capture', 'Malformed BMP');
  const offset = data.readUInt32LE(10), header = data.readUInt32LE(14);
  const width = data.readInt32LE(18), heightSigned = data.readInt32LE(22), height = Math.abs(heightSigned);
  const bits = data.readUInt16LE(28), stride = Math.ceil(width * bits / 32) * 4;
  if (header < 40 || width <= 0 || height <= 0 || width * height > 16_777_216 ||
      ![24, 32].includes(bits) || data.readUInt32LE(30) !== 0 || offset < 14 + header || offset + stride * height > data.length) throw fail('invalid_capture', 'Unsupported BMP geometry or encoding');
  const pixels = Buffer.alloc((1 + width * 3) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const src = offset + (heightSigned > 0 ? height - y - 1 : y) * stride + x * bits / 8;
    const dst = y * (1 + width * 3) + 1 + x * 3;
    pixels[dst] = data[src + 2]; pixels[dst + 1] = data[src + 1]; pixels[dst + 2] = data[src];
  }
  const chunk = (type, payload) => { const body = Buffer.concat([Buffer.from(type), payload]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(payload.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), out.length - 4); return out; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(pixels, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}
export async function visualToolContent(name, result, view, selection, signal, options = {}) {
  const rendered = Array.isArray(options?.renderedContent) ? options.renderedContent : [];
  const deferred = Array.isArray(options?.additionalContexts)
    ? options.additionalContexts.flatMap((m) => (Array.isArray(m?.content) ? m.content : []))
    : [];
  const hasNativeBlocks = name === 'cua' || name === 'cua_run_code'
    || rendered.some((b) => b?.type === 'image')
    || deferred.some((b) => b?.type === 'image');
  if (hasNativeBlocks) {
    const blocks = [...rendered, ...deferred].filter((b) => b && typeof b === 'object' && (b.type === 'text' || b.type === 'image'));
    if (blocks.length > 0) return blocks;
  }
  const text = { type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) };
  if (!['computer_use_fast', 'computer_use', 'screen_capture'].includes(name)) return [text];
  let auto = [];
  if (autoScreenShots(result).length) {
    try {
      auto = await autoScreenContextBlocks(result, view, selection, signal);
    } catch (error) {
      if (error?.code === 'visual_model_unavailable' || error?.code === 'visual_store_unavailable') {
        return [text, { type: 'text', text: '[visual] 当前授权模型未声明图像输入能力，自动前后全屏截图仅返回元数据。' }];
      }
      throw error;
    }
  }
  if (!result?.image_path || result.must_reacquire_full_observation === true) return [text, ...auto];
  try {
    await requireVision(view, selection);
  } catch (error) {
    if (error?.code === 'visual_model_unavailable' || error?.code === 'visual_store_unavailable') {
      return [text, ...auto, { type: 'text', text: '[visual] 当前授权模型未声明图像输入能力，已仅返回结构化桌面状态（不含截图像素）。' }];
    }
    throw error;
  }
  return [text, ...auto, ...await captureImages(result, view, signal)];
}

export async function publicCaptureImages(result, view, selection, signal) {
  await requireVision(view, selection);
  return captureImages(result, view, signal);
}

/** Automatic captures are independent of observe_after; both phases travel with this result. */
function autoScreenShots(result) {
  const pairs = result?.auto_screen_context?.pairs;
  if (!Array.isArray(pairs)) return [];
  const shots = [];
  for (const pair of pairs) for (const phase of ['before', 'after']) {
    const shot = pair?.[phase];
    if (shot?.ok === true && shot.image_path) shots.push(shot);
  }
  return shots;
}

// Each auto capture gets its own caption block immediately before its image. The two halves
// are stored together, so an attachment failure is reported without discarding delivered input.
export async function autoScreenContextBlocks(result, view, selection, signal) {
  const shots = autoScreenShots(result);
  if (!shots.length) return [];
  await requireVision(view, selection);
  const loaded = [];
  for (const shot of shots) {
    try {
      loaded.push({ shot, input: await readCapture(shot, signal) });
    } catch (error) {
      loaded.push({ shot, error });
    }
  }
  const inputs = loaded.filter(row => row.input).map(row => row.input);
  const blocks = inputs.length ? await storeImages(inputs, view, signal) : [];
  const output = [];
  let index = 0;
  for (const row of loaded) {
    const phase = String(row.shot.phase || 'capture').toUpperCase();
    if (row.error) {
      output.push({ type: 'text', text: '[automatic full-screen ' + phase + '] image unavailable: ' + String(row.error?.message || row.error) });
      continue;
    }
    output.push({ type: 'text', text: String(row.shot.caption || ('[automatic full-screen ' + phase + '] ' + String(row.shot.at_iso || ''))) });
    output.push(blocks[index++]);
  }
  return output;
}

export async function publicAutoScreenContextBlocks(result, view, selection, signal) {
  return autoScreenContextBlocks(result, view, selection, signal);
}

async function readCapture(result, signal) {
  const target = await fs.realpath(result.image_path);
  const linuxRoot = process.platform === 'linux' ? '/tmp/newmark2dsh-cu-' + process.getuid() : null;
  let captureRoot;
  // The Linux backend owns /tmp/newmark2dsh-cu-<uid>. pixel-grid writes its annotated copy
  // beside the raw capture as grid-<uuid>.png; both stay confined to that secure directory.
  const linuxCaptureName = /^(?:capture-[0-9a-f]{32}|grid-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.png$/i;
  if (linuxRoot && path.dirname(target) === linuxRoot && linuxCaptureName.test(path.basename(target))) {
    const dir = await fs.lstat(linuxRoot);
    if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077)) throw fail('invalid_capture', 'Unsafe X11 capture directory');
    captureRoot = linuxRoot;
  } else {
    captureRoot = await fs.realpath(path.join(os.tmpdir(), 'newmark2dsh-computer-use'));
  }
  const relative = path.relative(captureRoot, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw fail('invalid_capture', 'Capture escapes the ComputerUse image directory');
  const stat = await fs.stat(target);
  if (!stat.isFile() || stat.size > MAX_BYTES || Date.now() - stat.mtimeMs > 60_000) throw fail('stale_capture', 'Capture is stale, oversized, or not a regular file');
  signal?.throwIfAborted();
  let data = await fs.readFile(target);
  let mediaType = result.image_mime || 'image/png';
  if (data.toString('ascii', 0, 2) === 'BM') { data = bmpToPng(data); mediaType = 'image/png'; }
  if (!data.length || data.length > MAX_BYTES || !['image/png','image/jpeg','image/webp','image/gif'].includes(mediaType)) {
    throw fail('invalid_images', 'Unsupported capture format or size');
  }
  return { data, mediaType };
}

async function captureImages(result, view, signal) {
  const input = await readCapture(result, signal);
  return storeImages([input], view, signal);
}
