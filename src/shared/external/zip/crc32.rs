// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP
// Build from the repository root (no Cargo dependencies):
// rustc +1.100.1 --edition 2024 --crate-type=cdylib --target wasm32-unknown-unknown -Copt-level=3 -Cpanic=abort -Cstrip=symbols -Clink-arg=-zstack-size=65536 -Clink-arg=--max-memory=1179648 src/shared/external/zip/crc32.rs -o src/shared/external/zip/crc32.wasm
#![no_std]

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const MAX_SPAN: usize = 1024 * 1024;
const SLICE_COUNT: usize = 16;
const POLYNOMIAL: u32 = 0xedb8_8320;
static mut SCRATCH: [u8; MAX_SPAN] = [0; MAX_SPAN];
static mut SLICES: [u32; 256 * SLICE_COUNT] = [0; 256 * SLICE_COUNT];
static mut SLICES_READY: bool = false;

#[inline(never)]
unsafe fn init_tables() {
    let table = (&raw mut SLICES).cast::<u32>();
    let mut index = 0;
    while index < 256 {
        let mut crc = index as u32;
        let mut bit = 0;
        while bit < 8 {
            crc = (crc >> 1) ^ ((0u32.wrapping_sub(crc & 1)) & POLYNOMIAL);
            bit += 1;
        }
        unsafe { table.add(index).write(crc) };
        index += 1;
    }
    while index < 256 * SLICE_COUNT {
        let previous = unsafe { table.add(index - 256).read() };
        let base = unsafe { table.add((previous & 0xff) as usize).read() };
        unsafe { table.add(index).write((previous >> 8) ^ base) };
        index += 1;
    }
    unsafe { (&raw mut SLICES_READY).write(true) };
}

#[unsafe(no_mangle)]
pub extern "C" fn scratch_ptr() -> usize {
    (&raw mut SCRATCH).cast::<u8>() as usize
}

// SAFETY: This private instance imports no functions and has no threads.
// The host stages `len` bytes (`<= MAX_SPAN`) before each synchronous call.
// No reference to the fixed scratch buffer escapes this function.
#[unsafe(no_mangle)]
pub extern "C" fn crc_update(previous: u32, len: usize) -> u32 {
    if len > MAX_SPAN {
        core::arch::wasm32::unreachable();
    }
    if !unsafe { (&raw const SLICES_READY).read() } {
        unsafe { init_tables() };
    }
    let slices = (&raw const SLICES).cast::<u32>();
    let ptr = (&raw const SCRATCH).cast::<u8>();
    let mut crc = previous;
    let mut i = 0;
    while i + SLICE_COUNT <= len {
        let (first, second, third, fourth) = unsafe {
            (
                crc ^ ptr.add(i).cast::<u32>().read_unaligned().to_le(),
                ptr.add(i + 4).cast::<u32>().read_unaligned().to_le(),
                ptr.add(i + 8).cast::<u32>().read_unaligned().to_le(),
                ptr.add(i + 12).cast::<u32>().read_unaligned().to_le(),
            )
        };
        unsafe {
            crc = slices.add(3840 + (first & 255) as usize).read()
                ^ slices.add(3584 + (first >> 8 & 255) as usize).read()
                ^ slices.add(3328 + (first >> 16 & 255) as usize).read()
                ^ slices.add(3072 + (first >> 24) as usize).read()
                ^ slices.add(2816 + (second & 255) as usize).read()
                ^ slices.add(2560 + (second >> 8 & 255) as usize).read()
                ^ slices.add(2304 + (second >> 16 & 255) as usize).read()
                ^ slices.add(2048 + (second >> 24) as usize).read()
                ^ slices.add(1792 + (third & 255) as usize).read()
                ^ slices.add(1536 + (third >> 8 & 255) as usize).read()
                ^ slices.add(1280 + (third >> 16 & 255) as usize).read()
                ^ slices.add(1024 + (third >> 24) as usize).read()
                ^ slices.add(768 + (fourth & 255) as usize).read()
                ^ slices.add(512 + (fourth >> 8 & 255) as usize).read()
                ^ slices.add(256 + (fourth >> 16 & 255) as usize).read()
                ^ slices.add((fourth >> 24) as usize).read();
        }
        i += SLICE_COUNT;
    }
    while i < len {
        let byte = unsafe { ptr.add(i).read() } as u32;
        crc = (crc >> 8) ^ unsafe { slices.add(((crc ^ byte) & 255) as usize).read() };
        i += 1;
    }
    crc
}
