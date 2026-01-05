// lz4Decode.wgsl

// ─── Tune these to your max tile sizes ───────────────────────
const MAX_COMP_SIZE:   u32 = 262144u;  // max compressed bytes per tile
const MAX_DECOMP_SIZE: u32 = 65536u;   // max decompressed bytes per tile
// ─────────────────────────────────────────────────────────────

// Uniforms: actual sizes for this dispatch
@block
struct Params {
  compSize:   u32;    // number of valid bytes in compData
  decompSize: u32;    // number of bytes to write out
};
@group(0) @binding(2)
var<uniform> params : Params;

// Binding 0: compressed data packed as u32 words
@group(0) @binding(0)
var<storage, read> compData : array<u32>;

// Binding 1: decompressed data out as u32 words (will pack 4 bytes each)
@group(0) @binding(1)
var<storage, read_write> decompData : array<u32>;

// Scratch arrays in workgroup memory (1 byte per u32 slot)
var<workgroup> compBytes : array<u32,   MAX_COMP_SIZE>;
var<workgroup> outBytes  : array<u32,   MAX_DECOMP_SIZE>;

// One-thread workgroup: decode the entire tile sequentially
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x != 0u) { return; } // only one invocation does the work

  // ── 1) Unpack compressed bytes into compBytes ───────────────
  for (var i: u32 = 0u; i < params.compSize; i = i + 1u) {
    let w     = compData[i / 4u];
    let shift = (i % 4u) * 8u;
    compBytes[i] = (w >> shift) & 0xFFu;
  }

  // ── 2) LZ4 decode state machine ────────────────────────────
  var readPtr:  u32 = 0u;
  var writePtr: u32 = 0u;

  loop { 
    if (readPtr >= params.compSize) { break; }

    // 2.1) Token byte
    let token = compBytes[readPtr];
    readPtr = readPtr + 1u;

    // 2.2) Literal length
    var litLen = token >> 4u;
    if (litLen == 15u) {
      loop {
        let b = compBytes[readPtr];
        readPtr = readPtr + 1u;
        litLen = litLen + b;
        if (b != 255u) { break; }
      }
    }
    // 2.3) Copy literals
    for (var i: u32 = 0u; i < litLen; i = i + 1u) {
      outBytes[writePtr] = compBytes[readPtr];
      writePtr = writePtr + 1u;
      readPtr  = readPtr  + 1u;
    }

    // 2.4) Check for end
    if (readPtr >= params.compSize) { break; }

    // 2.5) Match offset (little-endian u16)
    let offset = compBytes[readPtr] | (compBytes[readPtr + 1u] << 8u);
    readPtr = readPtr + 2u;

    // 2.6) Match length
    var matchLen = (token & 0xFu) + 4u;
    if ((token & 0xFu) == 15u) {
      loop {
        let b = compBytes[readPtr];
        readPtr = readPtr + 1u;
        matchLen = matchLen + b;
        if (b != 255u) { break; }
      }
    }
    // 2.7) Copy match from already-decoded bytes
    var matchPtr = writePtr - offset;
    for (var i: u32 = 0u; i < matchLen; i = i + 1u) {
      outBytes[writePtr] = outBytes[matchPtr];
      writePtr   = writePtr   + 1u;
      matchPtr   = matchPtr   + 1u;
    }
  }

  // ── 3) Pack outBytes (u8) back into decompData (u32 words) ──
  let wordCount = (params.decompSize + 3u) / 4u;
  for (var wIdx: u32 = 0u; wIdx < wordCount; wIdx = wIdx + 1u) {
    var packed: u32 = 0u;
    for (var b: u32 = 0u; b < 4u; b = b + 1u) {
      let idx = wIdx * 4u + b;
      let byteVal = select(0u, outBytes[idx], idx < params.decompSize);
      packed = packed | (byteVal << (b * 8u));
    }
    decompData[wIdx] = packed;
  }
}
