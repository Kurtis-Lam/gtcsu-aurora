const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
});

async function crc32(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

function record(fields, name) {
    const size = fields.reduce((sum, [width]) => sum + width, 0);
    const bytes = new Uint8Array(size + (name ? name.length : 0));
    const view = new DataView(bytes.buffer);
    let offset = 0;
    for (const [width, value] of fields) {
        if (width === 2) view.setUint16(offset, value, true);
        else view.setUint32(offset, value, true);
        offset += width;
    }
    if (name) bytes.set(name, offset);
    return bytes;
}

export async function buildZip(entries) {
    const now = new Date();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const parts = [];
    const directory = [];
    let offset = 0;
    let directorySize = 0;

    for (const { name, blob } of entries) {
        const encoded = new TextEncoder().encode(name);
        const shared = [[2, 20], [2, 0x0800], [2, 0], [2, time], [2, date], [4, await crc32(blob)], [4, blob.size], [4, blob.size], [2, encoded.length], [2, 0]];
        const local = record([[4, 0x04034b50], ...shared], encoded);
        const central = record([[4, 0x02014b50], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]], encoded);
        parts.push(local, blob);
        directory.push(central);
        offset += local.length + blob.size;
        directorySize += central.length;
    }

    const end = record([[4, 0x06054b50], [2, 0], [2, 0], [2, entries.length], [2, entries.length], [4, directorySize], [4, offset], [2, 0]]);
    return new Blob([...parts, ...directory, end], { type: 'application/zip' });
}