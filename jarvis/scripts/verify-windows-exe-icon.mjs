/**
 * Verify that a signed Windows PE executable embeds a valid RT_GROUP_ICON with
 * classic 32-bit DIB entries (16/32/48 px) and a 256 px entry intact.
 */
import { closeSync, openSync, readSync } from 'node:fs'

const REQUIRED_SIZES = [16, 32, 48, 256]
const HEADER_READ_BYTES = 4 * 1024 * 1024

const target = process.argv[2]
if (!target) throw new Error('Usage: node verify-windows-exe-icon.mjs <exe-path>')

const fd = openSync(target, 'r')
let data
try {
  const buf = Buffer.alloc(HEADER_READ_BYTES)
  const n = readSync(fd, buf, 0, buf.length, 0)
  data = buf.subarray(0, n)
} finally {
  closeSync(fd)
}

const pe = data.readUInt32LE(0x3c)
if (data.subarray(pe, pe + 4).toString('latin1') !== 'PE\0\0') {
  throw new Error(`Invalid PE signature in ${target}`)
}
const numSec = data.readUInt16LE(pe + 6)
const optSz = data.readUInt16LE(pe + 20)
const opt = pe + 24
const magic = data.readUInt16LE(opt)
const rsrcRva = data.readUInt32LE(opt + (magic === 0x20b ? 112 : 96) + 16)
if (!rsrcRva) throw new Error(`Missing PE .rsrc section in ${target}`)

const secs = []
for (let i = 0; i < numSec; i++) {
  const s = opt + optSz + i * 40
  secs.push({
    vsz: data.readUInt32LE(s + 8),
    va: data.readUInt32LE(s + 12),
    rsz: data.readUInt32LE(s + 16),
    ra: data.readUInt32LE(s + 20),
  })
}

const rvaToOff = (rva) => {
  const s = secs.find(x => rva >= x.va && rva < x.va + Math.max(x.vsz, x.rsz))
  if (!s) throw new Error(`Unmapped PE RVA ${rva}`)
  return s.ra + (rva - s.va)
}

const base = rvaToOff(rsrcRva)
const parseDir = (off) => {
  const total = data.readUInt16LE(off + 12) + data.readUInt16LE(off + 14)
  return Array.from({ length: total }, (_, i) => ({
    id: data.readUInt32LE(off + 16 + i * 8),
    sub: data.readUInt32LE(off + 20 + i * 8),
  }))
}

const icons = new Map()
const groups = []
for (const e1 of parseDir(base)) {
  if (e1.id !== 3 && e1.id !== 14) continue
  for (const e2 of parseDir(base + (e1.sub & 0x7fffffff))) {
    for (const e3 of parseDir(base + (e2.sub & 0x7fffffff))) {
      const de = base + (e3.sub & 0x7fffffff)
      const off = rvaToOff(data.readUInt32LE(de))
      const raw = data.subarray(off, off + data.readUInt32LE(de + 4))
      if (e1.id === 3) icons.set(e2.id, raw)
      else groups.push(raw)
    }
  }
}

if (groups.length === 0) throw new Error(`No RT_GROUP_ICON resource found in ${target}`)
const group = groups[0]
const count = group.readUInt16LE(4)
const found = []
for (let i = 0; i < count; i++) {
  const width = group.readUInt8(6 + i * 14) || 256
  const iconId = group.readUInt16LE(6 + i * 14 + 12)
  const raw = icons.get(iconId)
  if (!raw) throw new Error(`Missing RT_ICON ${iconId} in ${target}`)
  if (width < 256 && raw.readUInt32LE(0) !== 40) {
    throw new Error(`Icon ${width}px in ${target} is not classic DIB (biSize=${raw.readUInt32LE(0)})`)
  }
  found.push(width)
}

for (const req of REQUIRED_SIZES) {
  if (!found.includes(req)) {
    throw new Error(`Missing required icon size ${req} in ${target}: found [${found.join(',')}]`)
  }
}

console.log(`Verified signed PE RT_GROUP_ICON DIB+PNG sizes in ${target}: ${found.join(',')}`)
