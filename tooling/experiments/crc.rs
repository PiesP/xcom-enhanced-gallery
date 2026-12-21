// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP
// Standalone trial only. rustc +1.100.1 --edition 2024 --crate-type=cdylib --target wasm32-unknown-unknown -Copt-level=3 -Cpanic=abort -Cstrip=symbols -Clink-arg=-zstack-size=65536 crc.rs -o crc.wasm
const MAX_SPAN: usize = 1024 * 1024;
const SLICE_COUNT: usize = 16;
const POLYNOMIAL: u32 = 0xedb8_8320;
static mut SCRATCH: [u8; MAX_SPAN] = [0; MAX_SPAN];
static SLICES: [u32; 256 * SLICE_COUNT] = tables();

const fn tables() -> [u32; 256 * SLICE_COUNT] {
    let mut table = [0; 256 * SLICE_COUNT];
    let mut index = 0;
    while index < 256 {
        let mut crc = index as u32;
        let mut bit = 0;
        while bit < 8 {
            crc = (crc >> 1) ^ ((0u32.wrapping_sub(crc & 1)) & POLYNOMIAL);
            bit += 1;
        }
        table[index] = crc;
        index += 1;
    }
    while index < table.len() {
        let previous = table[index - 256];
        table[index] = (previous >> 8) ^ table[(previous & 0xff) as usize];
        index += 1;
    }
    table
}

#[unsafe(no_mangle)]
pub extern "C" fn scratch_ptr() -> usize {
    (&raw mut SCRATCH).cast::<u8>() as usize
}

#[unsafe(no_mangle)]
pub extern "C" fn noop_update(previous: u32, ptr: usize, len: usize) -> u32 {
    assert!(ptr == scratch_ptr() && len <= MAX_SPAN);
    previous
}

#[unsafe(no_mangle)]
pub extern "C" fn crc_update(previous: u32, ptr: usize, len: usize) -> u32 {
    assert!(ptr == scratch_ptr() && len <= MAX_SPAN);
    // A synchronous call exclusively borrows a bounded prefix of this private
    // instance's scratch memory. The caller stages it before each call.
    let input = unsafe { std::slice::from_raw_parts(ptr as *const u8, len) };
    let mut crc = previous;
    let mut stripes = input.chunks_exact(SLICE_COUNT);
    for stripe in &mut stripes {
        let first = crc ^ u32::from_le_bytes(stripe[..4].try_into().unwrap());
        let second = u32::from_le_bytes(stripe[4..8].try_into().unwrap());
        let third = u32::from_le_bytes(stripe[8..12].try_into().unwrap());
        let fourth = u32::from_le_bytes(stripe[12..16].try_into().unwrap());
        crc = SLICES[3840 + (first & 255) as usize]
            ^ SLICES[3584 + (first >> 8 & 255) as usize]
            ^ SLICES[3328 + (first >> 16 & 255) as usize]
            ^ SLICES[3072 + (first >> 24) as usize]
            ^ SLICES[2816 + (second & 255) as usize]
            ^ SLICES[2560 + (second >> 8 & 255) as usize]
            ^ SLICES[2304 + (second >> 16 & 255) as usize]
            ^ SLICES[2048 + (second >> 24) as usize]
            ^ SLICES[1792 + (third & 255) as usize]
            ^ SLICES[1536 + (third >> 8 & 255) as usize]
            ^ SLICES[1280 + (third >> 16 & 255) as usize]
            ^ SLICES[1024 + (third >> 24) as usize]
            ^ SLICES[768 + (fourth & 255) as usize]
            ^ SLICES[512 + (fourth >> 8 & 255) as usize]
            ^ SLICES[256 + (fourth >> 16 & 255) as usize]
            ^ SLICES[(fourth >> 24) as usize];
    }
    for byte in stripes.remainder() {
        crc = (crc >> 8) ^ SLICES[((crc as u8) ^ byte) as usize];
    }
    crc
}
