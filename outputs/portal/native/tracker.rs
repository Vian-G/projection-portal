use skeleton_depth::mask::{Mask, FG};
use std::slice;

const CHANGE_MM: u16 = 140;

pub struct DepthTracker {
    width: usize,
    height: usize,
}

#[repr(C)]
pub struct Head {
    x: f32,
    y: f32,
    depth_mm: f32,
}

fn median(v: &mut [f32]) -> f32 {
    v.sort_unstable_by(|a,b| a.total_cmp(b));
    v[v.len()/2]
}

#[no_mangle]
pub extern "C" fn tracker_create(
    width: usize, height: usize
) -> *mut DepthTracker {
    Box::into_raw(Box::new(DepthTracker {
        width, height
    }))
}

#[no_mangle]
pub unsafe extern "C" fn tracker_destroy(
    state: *mut DepthTracker
) {
    drop(Box::from_raw(state));
}

#[no_mangle]
pub unsafe extern "C" fn tracker_head(
    state: *mut DepthTracker,
    depth: *const u16,
    background: *const u16,
    out: *mut Head,
) -> bool {
    let s = &*state;
    let w = s.width;
    let h = s.height;
    let step = 2;

    let depth = slice::from_raw_parts(depth, w*h);
    let bg = slice::from_raw_parts(background, w*h);

    let fg = |i: usize| {
        depth[i] >= 350 &&
        depth[i].saturating_add(CHANGE_MM) < bg[i]
    };

    let mut mask = Mask::new(w/step, h/step);

    for y in 0..mask.h {
        for x in 0..mask.w {
            let i = y*step*w + x*step;

            if fg(i) && (fg(i+1) || fg(i+w)) {
                mask.set(x,y,FG);
            }
        }
    }

    mask.keep_largest_region();

    if mask.count_fg() < 120 {
        return false;
    }

    // Measure solid silhouette row boundaries.
    let mut rows = vec![None; mask.h];

    for y in 0..mask.h {
        let mut left = mask.w;
        let mut right = 0;
        let mut count = 0;

        for x in 0..mask.w {
            if mask.is_fg(x as i32,y as i32) {
                left = left.min(x);
                right = right.max(x);
                count += 1;
            }
        }

        if count >= 3 {
            rows[y] = Some((left,right,count));
        }
    }

    // Require three supported rows instead of
    // trusting an isolated highest pixel.
    let crown = match (0..mask.h.saturating_sub(2))
        .find(|&y| {
            rows[y].is_some() &&
            rows[y+1].is_some() &&
            rows[y+2].is_some()
        }) {
        Some(y) if y > 0 => y,
        _ => return false,
    };

    // Obtain approximate range for scale estimation.
    let mut rough = Vec::new();

    for y in crown..(crown+5).min(mask.h) {
        if let Some((l,r,_)) = rows[y] {
            for x in l..=r {
                if mask.is_fg(x as i32,y as i32) {
                    rough.push(
                        depth[y*step*w+x*step] as f32
                    );
                }
            }
        }
    }

    if rough.len() < 8 {
        return false;
    }

    let z0 = median(&mut rough);

    // Approximate projected width of a 17 cm head.
    let hw = (w as f32 * 0.53 * 170.0
        / z0 / step as f32).max(4.0);

    let start = crown + (hw*0.25).round() as usize;
    let end = (crown + (hw*0.85).round() as usize)
        .min(mask.h);

    let mut centers = Vec::new();
    let mut depths = Vec::new();

    for y in start..end {
        if let Some((l,r,_)) = rows[y] {
            let width = (r-l+1) as f32;

            if width < hw*0.35 || width > hw*1.8 {
                continue;
            }

            centers.push((l+r) as f32 * 0.5);

            // Sample the head interior, not its edge.
            let trim = ((r-l) as f32*0.25) as usize;

            for x in (l+trim)..=(r-trim) {
                let i = y*step*w+x*step;

                if mask.is_fg(x as i32,y as i32)
                    && fg(i)
                {
                    depths.push(depth[i] as f32);
                }
            }
        }
    }

    if centers.len() < 3 || depths.len() < 12 {
        return false;
    }

    *out = Head {
        x: median(&mut centers)*step as f32,
        y: crown as f32*step as f32,
        depth_mm: median(&mut depths),
    };

    true
}
