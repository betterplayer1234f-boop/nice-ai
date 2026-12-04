import struct, sys, zlib
src, dst = sys.argv[1], sys.argv[2]
d = open(src, 'rb').read()
h = struct.unpack('>25I', d[:100])
hsize, ver, fmt, depth, w, hgt, xoff, border, bunit, bbo, bpad, bpp, bpl, vclass, rm, gm, bm, bprgb, cmap, ncol = h[:20]
off = hsize + ncol * 12
rows = []
le = (border == 0)
for y in range(hgt):
    row = d[off + y * bpl: off + y * bpl + w * (bpp // 8)]
    px = bytearray(w * 3)
    step = bpp // 8
    if le:  # B G R X
        px[0::3] = row[2::step]; px[1::3] = row[1::step]; px[2::3] = row[0::step]
    else:   # X R G B
        px[0::3] = row[1::step]; px[1::3] = row[2::step]; px[2::3] = row[3::step]
    rows.append(b'\x00' + bytes(px))
raw = zlib.compress(b''.join(rows), 6)
def chunk(t, b): return struct.pack('>I', len(b)) + t + b + struct.pack('>I', zlib.crc32(t + b) & 0xffffffff)
open(dst, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, hgt, 8, 2, 0, 0, 0)) + chunk(b'IDAT', raw) + chunk(b'IEND', b''))
print("wrote", dst, w, hgt)
