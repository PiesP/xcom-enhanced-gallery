// SPDX-License-Identifier: MIT
// Study only. rustc +1.100.1 --edition 2024 --crate-type=cdylib --target wasm32-unknown-unknown -Copt-level=3 -Cpanic=abort -Cstrip=symbols -Clink-arg=-zstack-size=16384 -Clink-arg=--max-memory=65536 validation/performance/rank.rs -o validation/performance/rank.wasm
#![no_std]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
static mut ITEMS: [[f64; 3]; 256] = [[0.; 3]; 256];
#[unsafe(no_mangle)]
pub extern "C" fn pointer() -> usize {
    (&raw mut ITEMS) as usize
}
#[unsafe(no_mangle)]
pub extern "C" fn noop(n: usize, _: f64, _: f64, _: f64, _: f64, _: f64) -> usize {
    n
}
#[unsafe(no_mangle)]
pub extern "C" fn rank(
    n: usize,
    y: f64,
    h: f64,
    active: f64,
    threshold: f64,
    proximity: f64,
) -> i32 {
    // SAFETY: this private, single-threaded instance has no imports or reentrancy.
    // The host writes three doubles per item before a synchronous call.
    let items = unsafe { &*(&raw const ITEMS) };
    let bottom = y + h;
    let center = y + h / 2.;
    let (mut top, mut vis, mut near) = (-1, -1, -1);
    let (mut dt, mut ratio, mut dc, mut dn) =
        (f64::INFINITY, threshold, f64::INFINITY, f64::INFINITY);
    for (i, &[index, t, height]) in items[..n].iter().enumerate() {
        let slot = (i as i32) * 3;
        let end = t + height;
        if active == index && height > 0. && t >= y && end <= bottom {
            return slot + 1;
        }
        let visible = if height > 0. {
            (end.min(bottom) - t.max(y)).max(0.) / height
        } else {
            0.
        };
        let d = (t + height / 2. - center).abs();
        if d < dn {
            dn = d;
            near = slot + 2
        }
        if visible > threshold {
            let dist = (t - y).abs();
            if dist <= proximity && dist < dt {
                dt = dist;
                top = slot
            }
            if visible > ratio || (visible == ratio && d < dc) {
                ratio = visible;
                dc = d;
                vis = slot + 1
            }
        }
    }
    if top >= 0 {
        top
    } else if vis >= 0 {
        vis
    } else {
        near
    }
}
