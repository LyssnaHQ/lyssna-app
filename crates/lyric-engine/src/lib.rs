//! Lyssna's lyric timing and motion. The web view loads this as WebAssembly
//! and keeps only DOM work in TypeScript.

mod audio;
pub mod collection;
pub mod colors;
pub mod formats;
pub mod gibberish;
pub mod gravity;
pub mod motion;
pub mod song_parts;
pub mod tempo;
pub mod transfer;
pub mod tuning;
pub mod view;
pub mod voice_colors;
pub mod word_sync;
pub mod wrapped_layout;

use std::cell::RefCell;

use motion::{CountdownSprings, Dot, DotCurves, Goal, Motion, SyllableSprings, Tuning};
use wasm_bindgen::prelude::*;

thread_local! {
    static MOTION: RefCell<Motion> = RefCell::new(Motion::default());
    static DOTS: DotCurves = DotCurves::default();
}

fn with_motion<T>(read: impl FnOnce(&Motion) -> T) -> T {
    MOTION.with(|motion| read(&motion.borrow()))
}

fn goal_values(goals: &[Goal]) -> Vec<f64> {
    goals
        .iter()
        .flat_map(|goal| [goal.scale, goal.lift, goal.glow, goal.gradient])
        .collect()
}

#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = tuneMotion)]
pub fn tune_motion(
    legacy: bool,
    idle_scale: f64,
    word_peak_scale: f64,
    letter_peak_scale: f64,
    vertical_strength: f64,
    glow_strength: f64,
    scale_frequency: f64,
    scale_damping: f64,
    vertical_frequency: f64,
    vertical_damping: f64,
    glow_frequency: f64,
    glow_damping: f64,
    blur_strength: f64,
) {
    MOTION.with(|motion| {
        motion.borrow_mut().tune(Tuning {
            legacy,
            idle_scale,
            word_peak_scale,
            letter_peak_scale,
            vertical_strength,
            glow_strength,
            scale_frequency,
            scale_damping,
            vertical_frequency,
            vertical_damping,
            glow_frequency,
            glow_damping,
            blur_strength,
        })
    });
}

/// 0 scale, 1 letter scale, 2 lift, 3 letter lift, 4 glow.
#[wasm_bindgen(js_name = motionCurve)]
pub fn motion_curve(curve: u8, x: f64) -> f64 {
    with_motion(|motion| match curve {
        0 => motion.scale.at(x),
        1 => motion.letter_scale.at(x),
        2 => motion.lift.at(x),
        3 => motion.letter_lift.at(x),
        _ => motion.glow.at(x),
    })
}

/// Scalars and spring settings, in the order `lyric-motion.ts` reads them.
#[wasm_bindgen(js_name = motionSettings)]
pub fn motion_settings() -> Vec<f64> {
    with_motion(|motion| {
        vec![
            motion.idle_scale,
            motion.sung_letter_glow,
            motion.emphasis_tail_ms,
            motion.lead_ms,
            motion.blur_per_line,
            motion.max_blur,
            motion.scale_spring.0,
            motion.scale_spring.1,
            motion.lift_spring.0,
            motion.lift_spring.1,
            motion.glow_spring.0,
            motion.glow_spring.1,
        ]
    })
}

#[wasm_bindgen(js_name = wordGoal)]
pub fn word_goal(start: f64, end: f64, time: f64) -> Vec<f64> {
    with_motion(|motion| goal_values(&[motion.word_goal(start, end, time)]))
}

#[wasm_bindgen(js_name = letterGoals)]
pub fn letter_goals(start: f64, end: f64, time: f64, count: usize) -> Vec<f64> {
    with_motion(|motion| goal_values(&motion.letter_goals(start, end, time, count)))
}

#[wasm_bindgen(js_name = simpleGoal)]
pub fn simple_goal(start: f64, end: f64, time: f64) -> Vec<f64> {
    goal_values(&[motion::simple_goal(start, end, time)])
}

/// 0 unsung, 1 active, 2 sung.
#[wasm_bindgen(js_name = sungState)]
pub fn sung_state(start: f64, end: f64, time: f64) -> u8 {
    motion::sung(start, end, time) as u8
}

#[wasm_bindgen(js_name = lineBlur)]
pub fn line_blur(distance: f64) -> f64 {
    with_motion(|motion| motion.line_blur(distance))
}

#[wasm_bindgen(js_name = glideScroll)]
pub fn glide_scroll(from: f64, to: f64, elapsed: f64) -> f64 {
    motion::glide_scroll(from, to, elapsed)
}

#[wasm_bindgen(js_name = stepScroll)]
pub fn step_scroll(position: f64, velocity: f64, target: f64, seconds: f64) -> Vec<f64> {
    let (position, velocity) = motion::step_scroll(position, velocity, target, seconds);
    vec![position, velocity]
}

#[wasm_bindgen(js_name = vocalEnd)]
pub fn vocal_end(end: f64, word_ends: &[f64]) -> f64 {
    motion::Line {
        end,
        word_ends: word_ends.to_vec(),
        ..Default::default()
    }
    .vocal_end()
}

fn gap_values(gap: &motion::VocalGap) -> [f64; 4] {
    [gap.start, gap.end, gap.after as f64, gap.opposite]
}

#[wasm_bindgen(js_name = isEmphasis)]
pub fn is_emphasis(start: f64, end: f64, text: &str, estimated: bool) -> bool {
    motion::is_emphasis(start, end, text, estimated)
}

#[wasm_bindgen(js_name = wordGroupSizes)]
pub fn word_group_sizes(texts: Vec<String>) -> Vec<u32> {
    motion::word_group_sizes(texts.iter().map(String::as_str))
        .into_iter()
        .map(|size| size as u32)
        .collect()
}

fn dot_values(dots: &[Dot]) -> Vec<f64> {
    dots.iter()
        .flat_map(|dot| [dot.opacity, dot.scale, dot.glow, dot.lift])
        .collect()
}

fn dots_from(values: &[f64]) -> Vec<Dot> {
    values
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&[opacity, scale, glow, lift]| Dot {
            opacity,
            scale,
            glow,
            lift,
        })
        .collect()
}

#[wasm_bindgen(js_name = countdownVisible)]
pub fn countdown_visible(gap_start: f64, gap_end: f64, time: f64) -> bool {
    motion::countdown_visible(gap_start, gap_end, time)
}

/// Three dots as `opacity, scale, glow, lift` fours.
#[wasm_bindgen(js_name = countdownDots)]
pub fn countdown_dots(gap_start: f64, gap_end: f64, time: f64, reduce_motion: bool) -> Vec<f64> {
    DOTS.with(|curves| dot_values(&curves.dots(gap_start, gap_end, time, reduce_motion)))
}

#[wasm_bindgen]
pub struct Spline(motion::Spline);

#[wasm_bindgen]
impl Spline {
    /// Points as `x, y` pairs.
    #[wasm_bindgen(constructor)]
    pub fn new(points: &[f64]) -> Self {
        let pairs: Vec<(f64, f64)> = points
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&[x, y]| (x, y))
            .collect();
        Self(motion::Spline::new(&pairs))
    }

    pub fn at(&self, x: f64) -> f64 {
        self.0.at(x)
    }
}

#[wasm_bindgen]
pub struct Spring(motion::Spring);

#[wasm_bindgen]
impl Spring {
    #[wasm_bindgen(constructor)]
    pub fn new(position: f64, frequency: f64, damping: f64) -> Self {
        Self(motion::Spring::new(position, frequency, damping))
    }

    pub fn step(&mut self, seconds: f64) -> f64 {
        self.0.step(seconds)
    }

    #[wasm_bindgen(getter)]
    pub fn position(&self) -> f64 {
        self.0.position
    }

    #[wasm_bindgen(setter)]
    pub fn set_position(&mut self, value: f64) {
        self.0.position = value;
    }

    #[wasm_bindgen(getter)]
    pub fn velocity(&self) -> f64 {
        self.0.velocity
    }

    #[wasm_bindgen(setter)]
    pub fn set_velocity(&mut self, value: f64) {
        self.0.velocity = value;
    }

    #[wasm_bindgen(getter)]
    pub fn goal(&self) -> f64 {
        self.0.goal
    }

    #[wasm_bindgen(setter)]
    pub fn set_goal(&mut self, value: f64) {
        self.0.goal = value;
    }

    #[wasm_bindgen(getter)]
    pub fn damping(&self) -> f64 {
        self.0.damping
    }

    #[wasm_bindgen(setter)]
    pub fn set_damping(&mut self, value: f64) {
        self.0.damping = value;
    }

    #[wasm_bindgen(getter)]
    pub fn asleep(&self) -> bool {
        self.0.asleep()
    }
}

#[wasm_bindgen]
#[derive(Default)]
pub struct Countdown(CountdownSprings);

#[wasm_bindgen]
impl Countdown {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    /// Targets and result as `opacity, scale, glow, lift` fours.
    pub fn frame(&mut self, targets: &[f64], time: f64, now: f64, snap: bool) -> Vec<f64> {
        dot_values(&self.0.frame(&dots_from(targets), time, now, snap))
    }
}

/// Values per piece: fill position (percent), scale, lift (em), glow radius
/// (px) and glow opacity (percent). NaN leaves a style untouched.
pub const PIECE_VALUES: usize = 5;

/// One rendered syllable of a live line, with its held word's letters. The
/// animator steps it every frame and writes the values it returns.
#[wasm_bindgen]
pub struct Syllable {
    start: f64,
    end: f64,
    letter_offset: usize,
    letter_count: usize,
    calm: f64,
    simple: bool,
    primed: bool,
    word: SyllableSprings,
    letters: Vec<SyllableSprings>,
    values: Vec<f64>,
}

#[wasm_bindgen]
impl Syllable {
    /// `letters` is how many of the held word's letters this piece shows,
    /// starting at `letter_offset` of `letter_count`.
    #[allow(clippy::too_many_arguments)]
    #[wasm_bindgen(constructor)]
    pub fn new(
        start: f64,
        end: f64,
        emphasis: bool,
        letters: usize,
        letter_offset: usize,
        letter_count: usize,
        calm: f64,
        simple: bool,
    ) -> Self {
        with_motion(|motion| {
            let mut word = motion.springs(motion.scale.at(0.0), motion.lift.at(0.0));
            if simple {
                let rest = motion::simple_goal(1.0, 2.0, 0.0).lift;
                word.lift.position = rest;
                word.lift.goal = rest;
            }
            Self {
                start,
                end: end
                    - if emphasis {
                        motion.emphasis_tail_ms
                    } else {
                        0.0
                    },
                letter_offset,
                letter_count: if letters > 0 && letter_count == 0 {
                    letters
                } else {
                    letter_count
                },
                calm,
                simple,
                primed: false,
                word,
                letters: (0..letters)
                    .map(|_| {
                        motion.springs(motion.letter_scale.at(0.0), motion.letter_lift.at(0.0))
                    })
                    .collect(),
                values: vec![f64::NAN; PIECE_VALUES * (1 + letters)],
            }
        })
    }

    /// Steps the springs to song `time` and reports whether any still move.
    pub fn step(&mut self, time: f64, seconds: f64, reduce_motion: bool) -> bool {
        if self.simple {
            self.values.fill(f64::NAN);
            self.primed = true;
            self.step_simple(time, seconds, reduce_motion)
        } else {
            with_motion(|motion| {
                self.step_full(motion, time + motion.lead_ms, seconds, reduce_motion)
            })
        }
    }

    /// The values the last step produced, piece by piece, word first.
    pub fn values(&self) -> Vec<f64> {
        self.values.clone()
    }

    #[wasm_bindgen(js_name = valuesPtr)]
    pub fn values_ptr(&self) -> *const f64 {
        self.values.as_ptr()
    }

    #[wasm_bindgen(js_name = valuesLen)]
    pub fn values_len(&self) -> usize {
        self.values.len()
    }

    fn set(&mut self, piece: usize, slot: usize, value: f64) {
        self.values[piece * PIECE_VALUES + slot] = value;
    }

    fn step_simple(&mut self, time: f64, seconds: f64, reduce_motion: bool) -> bool {
        let goal = motion::simple_goal(self.start, self.end, time);
        if self.letters.is_empty() {
            self.set(0, 0, goal.gradient);
        } else {
            let share = (self.end - self.start) / self.letter_count.max(1) as f64;
            for part in 0..self.letters.len() {
                let from = self.start + (self.letter_offset + part) as f64 * share;
                let fill = motion::simple_goal(from, from + share, time).gradient;
                self.set(1 + part, 0, fill);
            }
        }
        if reduce_motion {
            return false;
        }
        let lift = self.word.step(goal, seconds).lift;
        self.set(0, 2, lift);
        !self.word.lift.asleep()
    }

    fn apply(
        &mut self,
        piece: usize,
        goal: Goal,
        seconds: f64,
        glow: Option<(f64, f64)>,
        reduce_motion: bool,
    ) {
        if glow.is_some() {
            self.set(piece, 0, goal.gradient);
        }
        if reduce_motion {
            return;
        }
        let springs = if piece == 0 {
            &mut self.word
        } else {
            &mut self.letters[piece - 1]
        };
        let pose = springs.step(goal, seconds);
        let calm = self.calm;
        self.set(piece, 1, 1.0 + (pose.scale - 1.0) * calm);
        self.set(piece, 2, pose.lift * calm);
        if let Some((radius, opacity)) = glow {
            let strength = pose.glow.max(0.0);
            self.set(piece, 3, 4.0 + radius * strength * calm);
            self.set(piece, 4, (strength * opacity * calm).clamp(0.0, 100.0));
        }
    }

    fn step_full(
        &mut self,
        motion: &Motion,
        ahead: f64,
        seconds: f64,
        reduce_motion: bool,
    ) -> bool {
        if self.primed
            && !reduce_motion
            && ahead <= self.start
            && self.word.asleep()
            && self.letters.iter().all(|letter| letter.asleep())
        {
            return false;
        }
        self.values.fill(f64::NAN);
        self.primed = true;
        let goal = motion.word_goal(self.start, self.end, ahead);
        let word_glow = self.letters.is_empty().then_some((2.0, 35.0));
        // A sung word bouncing past rest keeps moving after its line ends.
        if ahead >= self.end {
            self.word.settle();
            for letter in &mut self.letters {
                letter.settle();
            }
        }
        self.apply(0, goal, seconds, word_glow, reduce_motion);
        if !self.letters.is_empty() {
            let goals = motion.letter_goals(self.start, self.end, ahead, self.letter_count);
            for part in 0..self.letters.len() {
                let Some(goal) = goals.get(self.letter_offset + part).copied() else {
                    break;
                };
                self.apply(1 + part, goal, seconds, Some((12.0, 185.0)), reduce_motion);
            }
        }
        !reduce_motion
            && (!self.word.asleep() || self.letters.iter().any(|letter| !letter.asleep()))
    }
}

/// A song's lines, parsed once and kept in the engine for the view's
/// per-frame questions.
#[wasm_bindgen]
pub struct LyricLines {
    lines: Vec<motion::Line>,
    gaps: Vec<motion::VocalGap>,
}

#[wasm_bindgen]
impl LyricLines {
    /// Lines as `start, end, opposite, background, word count, word ends…`.
    #[wasm_bindgen(constructor)]
    pub fn new(flat: &[f64]) -> Self {
        let lines = motion::lines_from_flat(flat);
        let gaps = motion::vocal_gaps(&lines);
        Self { lines, gaps }
    }

    #[wasm_bindgen(js_name = vocalEnd)]
    pub fn vocal_end(&self, index: usize) -> f64 {
        self.lines.get(index).map_or(0.0, motion::Line::vocal_end)
    }

    /// Gaps as `start, end, after, opposite` fours.
    #[wasm_bindgen(js_name = vocalGaps)]
    pub fn vocal_gaps(&self) -> Vec<f64> {
        self.gaps.iter().flat_map(gap_values).collect()
    }

    #[wasm_bindgen(js_name = vocalGap)]
    pub fn vocal_gap(&self, time: f64) -> Vec<f64> {
        let pos = self.gaps.partition_point(|gap| gap.end <= time);
        self.gaps
            .get(pos)
            .filter(|gap| time >= gap.start && time < gap.end)
            .map(|gap| gap_values(gap).to_vec())
            .unwrap_or_default()
    }

    #[wasm_bindgen(js_name = activeLines)]
    pub fn active_lines(&self, time: f64) -> Vec<u32> {
        view::active_lines(&self.lines, time)
            .into_iter()
            .map(|index| index as u32)
            .collect()
    }

    /// `cued` is the line clicked while paused, or -1.
    #[wasm_bindgen(js_name = primaryLine)]
    pub fn primary_line(&self, time: f64, cued: i32) -> u32 {
        view::primary_line(&self.lines, time, usize::try_from(cued).ok()) as u32
    }

    #[wasm_bindgen(js_name = highlighterTime)]
    pub fn highlighter_time(
        &self,
        index: usize,
        highlighter: bool,
        playing: bool,
        time: f64,
    ) -> f64 {
        self.lines.get(index).map_or(0.0, |line| {
            view::highlighter_time(highlighter, playing, time, line)
        })
    }

    #[wasm_bindgen(js_name = allSung)]
    pub fn all_sung(&self, time: f64) -> bool {
        view::all_sung(&self.lines, time)
    }

    #[wasm_bindgen(js_name = endsOnRight)]
    pub fn ends_on_right(&self, mirrored: bool) -> bool {
        view::ends_on_right(&self.lines, mirrored)
    }
}

#[wasm_bindgen(js_name = positionJumped)]
pub fn position_jumped(last: f64, now: f64) -> bool {
    view::jumped(last, now)
}

#[wasm_bindgen(js_name = cueHolds)]
pub fn cue_holds(playing: bool, position: f64, clicked_at: f64, line_start: f64) -> bool {
    view::cue_holds(playing, position, clicked_at, line_start)
}

#[wasm_bindgen(js_name = countdownTime)]
pub fn countdown_time(gap_start: f64, gap_end: f64, position: f64) -> f64 {
    view::countdown_time(gap_start, gap_end, position)
}

#[wasm_bindgen(js_name = scrollFocus)]
pub fn scroll_focus(card: bool, client_height: f64) -> f64 {
    view::focus(card, client_height)
}

#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = leadTop)]
pub fn lead_top(
    card: bool,
    compact: bool,
    stacked: bool,
    client_height: f64,
    opening: f64,
    focus: f64,
    first_line_height: f64,
) -> f64 {
    view::lead_top(
        card,
        compact,
        stacked,
        client_height,
        opening,
        focus,
        first_line_height,
    )
}

#[wasm_bindgen(js_name = scrollTarget)]
pub fn scroll_target(
    line_top: f64,
    line_height: f64,
    centred: bool,
    focus: f64,
    client_height: f64,
    scroll_height: f64,
) -> f64 {
    view::scroll_target(
        line_top,
        line_height,
        centred,
        focus,
        client_height,
        scroll_height,
    )
}

/// `floor` and `lead_top` are NaN when there is none, `harmonies` pairs of
/// top and height. Returns the target and the furthest the view may go.
#[wasm_bindgen(js_name = backingTarget)]
pub fn backing_target(
    base: f64,
    floor: f64,
    lead_top: f64,
    harmonies: &[f64],
    client_height: f64,
    end: f64,
) -> Vec<f64> {
    let known = |value: f64| (!value.is_nan()).then_some(value);
    let rows: Vec<(f64, f64)> = harmonies
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[top, height]| (top, height))
        .collect();
    let (target, limit) = view::backing_target(
        base,
        known(floor),
        known(lead_top),
        &rows,
        client_height,
        end,
    );
    vec![target, limit]
}

#[wasm_bindgen(js_name = heldTarget)]
pub fn held_target(target: f64, line_top: f64, card: bool, focus: f64, end: f64) -> f64 {
    view::held_target(target, line_top, card, focus, end)
}

#[wasm_bindgen(js_name = resumeFollowing)]
pub fn resume_following(
    now: f64,
    browsed_at: f64,
    line_top: f64,
    line_bottom: f64,
    view_top: f64,
    view_bottom: f64,
) -> bool {
    view::resume_following(
        now,
        browsed_at,
        line_top,
        line_bottom,
        view_top,
        view_bottom,
    )
}

/// The lyrics scroll position: a spring between lines and a glide after
/// seeks.
#[wasm_bindgen]
#[derive(Default)]
pub struct Scroller(view::Scroller);

#[wasm_bindgen]
impl Scroller {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    #[wasm_bindgen(getter)]
    pub fn position(&self) -> f64 {
        self.0.position
    }

    #[wasm_bindgen(setter)]
    pub fn set_position(&mut self, value: f64) {
        self.0.position = value;
    }

    #[wasm_bindgen(getter)]
    pub fn velocity(&self) -> f64 {
        self.0.velocity
    }

    #[wasm_bindgen(setter)]
    pub fn set_velocity(&mut self, value: f64) {
        self.0.velocity = value;
    }

    #[wasm_bindgen(getter)]
    pub fn target(&self) -> f64 {
        self.0.target
    }

    #[wasm_bindgen(setter)]
    pub fn set_target(&mut self, value: f64) {
        self.0.target = value;
    }

    #[wasm_bindgen(getter)]
    pub fn gliding(&self) -> bool {
        self.0.gliding()
    }

    #[wasm_bindgen(getter)]
    pub fn running(&self) -> bool {
        self.0.running()
    }

    #[wasm_bindgen(js_name = startGlide)]
    pub fn start_glide(&mut self, from: f64, now: f64) {
        self.0.start_glide(from, now);
    }

    #[wasm_bindgen(js_name = shiftGlide)]
    pub fn shift_glide(&mut self, by: f64) {
        self.0.shift_glide(by);
    }

    #[wasm_bindgen(js_name = stopGlide)]
    pub fn stop_glide(&mut self) {
        self.0.stop_glide();
    }

    pub fn start(&mut self, now: f64) {
        self.0.start(now);
    }

    pub fn place(&mut self) {
        self.0.place();
    }

    pub fn tick(&mut self, now: f64) -> f64 {
        self.0.tick(now)
    }
}

/// Fill position of a line without word timing, or NaN when it should rest.
#[wasm_bindgen(js_name = lineWipe)]
pub fn line_wipe(start: f64, end: f64, time: f64, simple: bool) -> f64 {
    if simple || time < start - 1000.0 {
        return f64::NAN;
    }
    let span = if end - start == 0.0 { 1.0 } else { end - start };
    120.0 * ((time - start) / span).clamp(0.0, 1.0) - 20.0
}

fn rect_at(values: &[f64], at: usize) -> Option<gravity::Rect> {
    let rect = values.get(at..at + 4)?;
    rect[0].is_finite().then(|| gravity::Rect {
        left: rect[0],
        top: rect[1],
        right: rect[2],
        bottom: rect[3],
    })
}

/// Fields as `width, height`, then `area, layout, cover, footer` rects of
/// four (NaN when absent), then any blocker rects.
fn field_from(values: &[f64]) -> gravity::Field {
    gravity::Field {
        width: values.first().copied().unwrap_or(0.0),
        height: values.get(1).copied().unwrap_or(0.0),
        area: rect_at(values, 2),
        layout: rect_at(values, 6),
        cover: rect_at(values, 10),
        footer: rect_at(values, 14),
        blockers: (18..values.len())
            .step_by(4)
            .filter_map(|at| rect_at(values, at))
            .collect(),
    }
}

fn bodies_from(values: &[f64]) -> Vec<gravity::Body> {
    values
        .chunks(gravity::BODY_VALUES)
        .map(gravity::Body::from_values)
        .collect()
}

fn body_values(bodies: &[gravity::Body]) -> Vec<f64> {
    bodies.iter().flat_map(gravity::Body::to_values).collect()
}

#[wasm_bindgen(js_name = gravityHash)]
pub fn gravity_hash(text: &str) -> u32 {
    gravity::hash(text)
}

#[wasm_bindgen(js_name = gravityRandom)]
pub fn gravity_random(seed: f64) -> f64 {
    gravity::random(seed)
}

#[wasm_bindgen(js_name = speedMultiplier)]
pub fn speed_multiplier(word_starts: &[f64]) -> f64 {
    gravity::speed_multiplier(word_starts)
}

#[wasm_bindgen(js_name = createBody)]
pub fn create_body(seed: f64, speed: f64, line_start: f64, order: f64) -> Vec<f64> {
    gravity::create_body(seed, speed, line_start, order)
        .to_values()
        .to_vec()
}

#[wasm_bindgen(js_name = measureBody)]
pub fn measure_body(body: &[f64], width: f64, height: f64) -> Vec<f64> {
    let mut body = gravity::Body::from_values(body);
    gravity::measure(&mut body, width, height);
    body.to_values().to_vec()
}

#[wasm_bindgen(js_name = constrainBody)]
pub fn constrain_body(body: &[f64], field: &[f64]) -> Vec<f64> {
    let mut body = gravity::Body::from_values(body);
    gravity::constrain(&mut body, &field_from(field));
    body.to_values().to_vec()
}

#[wasm_bindgen(js_name = bodyIntersects)]
pub fn body_intersects(body: &[f64], rect: &[f64]) -> bool {
    gravity::intersects(&gravity::Body::from_values(body), rect_at(rect, 0).as_ref())
}

/// Window motion as `x, y, vx, vy`, with NaN x and y before the first sample.
#[wasm_bindgen(js_name = trackWindow)]
pub fn track_window(motion: &[f64], x: f64, y: f64, dt: f64) -> Vec<f64> {
    let value = |index: usize| motion.get(index).copied().unwrap_or(f64::NAN);
    let mut window = gravity::WindowMotion {
        position: (value(0).is_finite() && value(1).is_finite()).then(|| (value(0), value(1))),
        vx: value(2),
        vy: value(3),
    };
    gravity::track_window(&mut window, Some((x, y)), dt);
    let (x, y) = window.position.unwrap_or((f64::NAN, f64::NAN));
    vec![x, y, window.vx, window.vy]
}

/// Steps shown and exiting bodies, optional rotation limits, visualiser
/// collisions, and word-to-word bounces in a single WASM call.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = stepGravityFrame)]
pub fn step_gravity_frame(
    bodies: &[f64],
    dt: f64,
    field: &[f64],
    window_vx: f64,
    window_vy: f64,
    exiting: &[f64],
    max_rotation: f64,
    rotation_speed: f64,
    bounce_words: bool,
    can_collide: &[u8],
    heights: &[f32],
    rise: &[f32],
    canvas_width: f64,
    bar_left: f64,
    bar_top: f64,
    bar_right: f64,
    bar_bottom: f64,
) -> Vec<f64> {
    let mut shown = bodies_from(bodies);
    let mut fading = bodies_from(exiting);
    let parsed_field = field_from(field);
    let adjust_rot = max_rotation < 180.0 || rotation_speed != 1.0;
    let before_angles: Vec<f64> = if adjust_rot {
        shown.iter().map(|body| body.angle).collect()
    } else {
        Vec::new()
    };
    gravity::step(
        &mut shown,
        dt,
        &parsed_field,
        (window_vx, window_vy),
        &mut fading,
    );
    if adjust_rot {
        for (body, before) in shown.iter_mut().zip(before_angles) {
            gravity::adjust_rotation(body, before, max_rotation, rotation_speed);
        }
    }
    if !heights.is_empty() && bar_right > bar_left && bar_bottom > bar_top {
        let bars = gravity::Rect {
            left: bar_left,
            top: bar_top,
            right: bar_right,
            bottom: bar_bottom,
        };
        for (index, body) in shown.iter_mut().enumerate() {
            if can_collide.get(index).copied().unwrap_or(0) == 0 {
                continue;
            }
            if let Some([y, vx, vy, spin]) = gravity::collide_with_visualiser(
                body.x,
                body.y,
                body.vx,
                body.vy,
                body.width,
                body.height,
                body.scale,
                body.angle,
                body.spin,
                heights,
                rise,
                canvas_width,
                bars,
            ) {
                body.y = y;
                body.vx = vx;
                body.vy = vy;
                body.spin = spin;
            }
        }
    }
    if bounce_words {
        gravity::bounce_words_apart(&mut shown, &parsed_field);
    }
    let mut values = body_values(&shown);
    values.extend(body_values(&fading));
    values
}

/// Steps shown bodies and fading ones together; returns both, shown first.
#[wasm_bindgen(js_name = stepBodies)]
pub fn step_bodies(
    bodies: &[f64],
    dt: f64,
    field: &[f64],
    window_vx: f64,
    window_vy: f64,
    exiting: &[f64],
) -> Vec<f64> {
    let mut shown = bodies_from(bodies);
    let mut fading = bodies_from(exiting);
    gravity::step(
        &mut shown,
        dt,
        &field_from(field),
        (window_vx, window_vy),
        &mut fading,
    );
    let mut values = body_values(&shown);
    values.extend(body_values(&fading));
    values
}

#[wasm_bindgen(js_name = adjustRotations)]
pub fn adjust_rotations(bodies: &[f64], before: &[f64], limit: f64, speed: f64) -> Vec<f64> {
    let mut bodies = bodies_from(bodies);
    for (body, before) in bodies.iter_mut().zip(before) {
        gravity::adjust_rotation(body, *before, limit, speed);
    }
    body_values(&bodies)
}

#[wasm_bindgen(js_name = bounceWordsApart)]
pub fn bounce_words_apart(bodies: &[f64], field: &[f64]) -> Vec<f64> {
    let mut bodies = bodies_from(bodies);
    gravity::bounce_words_apart(&mut bodies, &field_from(field));
    body_values(&bodies)
}

#[wasm_bindgen(js_name = spawnOverlap)]
pub fn spawn_overlap(body: &[f64], other: &[f64]) -> f64 {
    gravity::spawn_overlap(
        &gravity::Body::from_values(body),
        &gravity::Body::from_values(other),
    )
}

#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = spawnBody)]
pub fn spawn_body(
    body: &[f64],
    occupied: &[f64],
    field: &[f64],
    reduced: bool,
    across: f64,
    down: f64,
    phase: f64,
) -> Vec<f64> {
    let mut body = gravity::Body::from_values(body);
    gravity::spawn(
        &mut body,
        &bodies_from(occupied),
        &field_from(field),
        reduced,
        [across, down, phase],
    );
    body.to_values().to_vec()
}

/// `sizes` holds each line's body count; bodies run line after line.
#[wasm_bindgen(js_name = staticLayout)]
pub fn static_layout(bodies: &[f64], sizes: &[u32], field: &[f64]) -> Vec<f64> {
    let mut all = bodies_from(bodies).into_iter();
    let mut lines: Vec<Vec<gravity::Body>> = sizes
        .iter()
        .map(|&size| all.by_ref().take(size as usize).collect())
        .collect();
    gravity::static_layout(&mut lines, &field_from(field));
    lines.iter().flat_map(|line| body_values(line)).collect()
}

#[wasm_bindgen(js_name = visibleWordCount)]
pub fn visible_word_count(field: &[f64]) -> f64 {
    gravity::visible_word_count(&field_from(field))
}

#[wasm_bindgen(js_name = wordWindow)]
pub fn word_window(anchor: f64, total: f64, count: f64) -> Vec<f64> {
    gravity::word_window(anchor, total, count)
        .map(|(first, last)| vec![first, last])
        .unwrap_or_default()
}

/// Sizes as `width, height` pairs; returns each word's centre pair, then the
/// line height.
#[wasm_bindgen(js_name = lineLayout)]
pub fn line_layout(sizes: &[f64], width: f64, opposite: bool, gap: f64) -> Vec<f64> {
    let sizes: Vec<(f64, f64)> = sizes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[width, height]| (width, height))
        .collect();
    let (places, height) = gravity::line_layout(&sizes, width, opposite, gap);
    let mut values: Vec<f64> = places.into_iter().flat_map(|(x, y)| [x, y]).collect();
    values.push(height);
    values
}

/// A word group split into floating pieces.
#[wasm_bindgen]
pub struct GravityPieces(Vec<gravity::Piece>);

#[wasm_bindgen]
impl GravityPieces {
    /// `timing` holds `start, end, estimated` per word.
    #[wasm_bindgen(constructor)]
    pub fn new(texts: Vec<String>, timing: &[f64]) -> Self {
        let words: Vec<gravity::WordInput> = texts
            .into_iter()
            .zip(timing.as_chunks::<3>().0)
            .map(|(text, &[start, end, estimated])| gravity::WordInput {
                text,
                start,
                end,
                estimated: estimated != 0.0,
            })
            .collect();
        Self(gravity::gravity_pieces(&words))
    }

    pub fn texts(&self) -> Vec<String> {
        self.0.iter().map(|piece| piece.text.clone()).collect()
    }

    /// Per piece: `start, end, first, count, split, word start, word end,
    /// letter offset, letter count` (letters negative when not held).
    pub fn values(&self) -> Vec<f64> {
        self.0
            .iter()
            .flat_map(|piece| {
                [
                    piece.start,
                    piece.end,
                    piece.first as f64,
                    piece.count as f64,
                    if piece.split { 1.0 } else { 0.0 },
                    piece.word_start,
                    piece.word_end,
                    piece.letter_offset,
                    piece.letter_count,
                ]
            })
            .collect()
    }
}

#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = collideVisualiser)]
pub fn collide_visualiser(
    x: f64,
    y: f64,
    vx: f64,
    vy: f64,
    width: f64,
    height: f64,
    scale: f64,
    angle: f64,
    spin: f64,
    heights: &[f32],
    rise: &[f32],
    canvas_width: f64,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> Vec<f64> {
    gravity::collide_with_visualiser(
        x,
        y,
        vx,
        vy,
        width,
        height,
        scale,
        angle,
        spin,
        heights,
        rise,
        canvas_width,
        gravity::Rect {
            left,
            top,
            right,
            bottom,
        },
    )
    .map(|hit| hit.to_vec())
    .unwrap_or_default()
}

// Lyrics cross as JSON so every field the module doesn't touch survives. An
// empty answer means unchanged, so callers keep their own object.
fn with_lyrics(json: &str, change: impl FnOnce(&serde_json::Value) -> serde_json::Value) -> String {
    let Ok(lyrics) = serde_json::from_str(json) else {
        return String::new();
    };
    let changed = change(&lyrics);
    if changed == lyrics {
        String::new()
    } else {
        changed.to_string()
    }
}

#[wasm_bindgen(js_name = gibberishDictionaryCount)]
pub fn gibberish_dictionary_count() -> usize {
    gibberish::dictionary_count()
}

#[wasm_bindgen(js_name = gibberishWords)]
pub fn gibberish_words(words: Vec<String>) -> Vec<String> {
    gibberish::gibberish_words(&words)
}

#[wasm_bindgen(js_name = gibberishLine)]
pub fn gibberish_line(text: &str) -> String {
    gibberish::gibberish_line(text)
}

#[wasm_bindgen(js_name = gibberishSyllables)]
pub fn gibberish_syllables(syllables: Vec<String>) -> Vec<String> {
    gibberish::gibberish_syllables(&syllables)
}

#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = wrappedStoryLayout)]
pub fn wrapped_story_layout_wasm(story_json: &str) -> String {
    let parsed: serde_json::Value =
        serde_json::from_str(story_json).unwrap_or(serde_json::Value::Null);
    wrapped_layout::story_layout(&parsed).to_string()
}

#[wasm_bindgen(js_name = wrappedStoryDuration)]
pub fn wrapped_story_duration_wasm(story_json: &str) -> f64 {
    let parsed: serde_json::Value =
        serde_json::from_str(story_json).unwrap_or(serde_json::Value::Null);
    wrapped_layout::story_duration(&parsed)
}

#[wasm_bindgen(js_name = wrappedStoryWaits)]
pub fn wrapped_story_waits_wasm(story_json: &str) -> bool {
    let parsed: serde_json::Value =
        serde_json::from_str(story_json).unwrap_or(serde_json::Value::Null);
    wrapped_layout::story_waits(&parsed)
}

#[wasm_bindgen(js_name = wrappedStoryChoices)]
pub fn wrapped_story_choices_wasm(story_json: &str) -> String {
    let parsed: serde_json::Value =
        serde_json::from_str(story_json).unwrap_or(serde_json::Value::Null);
    wrapped_layout::story_choices(&parsed).to_string()
}

#[wasm_bindgen(js_name = wrappedCountdownPlaces)]
pub fn wrapped_countdown_places_wasm(stories_json: &str) -> String {
    let parsed: serde_json::Value =
        serde_json::from_str(stories_json).unwrap_or(serde_json::Value::Null);
    wrapped_layout::countdown_places(&parsed).to_string()
}

#[wasm_bindgen(js_name = parseTransfer)]
pub fn parse_transfer_wasm(text: &str) -> String {
    match transfer::parse_transfer(text) {
        Ok(value) => serde_json::json!({ "ok": value }).to_string(),
        Err(error) => serde_json::json!({ "error": error }).to_string(),
    }
}

#[wasm_bindgen(js_name = pluginPreferences)]
pub fn plugin_preferences_wasm(file_json: &str) -> String {
    let parsed: serde_json::Value =
        serde_json::from_str(file_json).unwrap_or(serde_json::Value::Null);
    match transfer::plugin_preferences(&parsed) {
        Ok(value) => serde_json::json!({ "ok": value }).to_string(),
        Err(error) => serde_json::json!({ "error": error }).to_string(),
    }
}

#[wasm_bindgen(js_name = standalonePreferences)]
pub fn standalone_preferences_wasm(file_json: &str) -> String {
    let parsed: serde_json::Value =
        serde_json::from_str(file_json).unwrap_or(serde_json::Value::Null);
    match transfer::standalone_preferences(&parsed) {
        Ok(value) => serde_json::json!({ "ok": value }).to_string(),
        Err(error) => serde_json::json!({ "error": error }).to_string(),
    }
}

#[wasm_bindgen(js_name = sharedSettings)]
pub fn shared_settings_wasm(settings_json: &str) -> String {
    let parsed: serde_json::Value =
        serde_json::from_str(settings_json).unwrap_or(serde_json::Value::Null);
    match transfer::shared_settings(&parsed) {
        Ok(value) => serde_json::json!({ "ok": value }).to_string(),
        Err(error) => serde_json::json!({ "error": error }).to_string(),
    }
}

#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = filterSortCollection)]
pub fn filter_sort_collection_wasm(
    rows_json: &str,
    query: &str,
    genre: &str,
    age: &str,
    length: &str,
    sort: &str,
    seed: i32,
    now_ms: f64,
) -> Vec<u32> {
    let parsed: Vec<serde_json::Value> = serde_json::from_str(rows_json).unwrap_or_default();
    let rows: Vec<collection::TrackRow> = parsed
        .iter()
        .map(|entry| {
            let s = |key: &str| {
                entry
                    .get(key)
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default()
                    .to_owned()
            };
            let f = |key: &str| entry.get(key).and_then(serde_json::Value::as_f64);
            let genres = entry
                .get("genres")
                .and_then(serde_json::Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(serde_json::Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            collection::TrackRow {
                uri: s("uri"),
                name: s("name"),
                album: s("album"),
                artists: s("artists"),
                genres,
                duration_ms: f("duration_ms").unwrap_or(0.0),
                release_ms: f("release_ms"),
                added_ms: f("added_ms"),
                plays: f("plays"),
            }
        })
        .collect();
    collection::filter_sort_indices(&rows, query, genre, age, length, sort, seed, now_ms)
}

#[wasm_bindgen(js_name = animatorParameters)]
pub fn animator_parameters_wasm() -> String {
    tuning::parameters_json()
}

#[wasm_bindgen(js_name = animatorValue)]
pub fn animator_value_wasm(id: &str, value: f64) -> f64 {
    tuning::clamp_value(id, value)
}

#[wasm_bindgen(js_name = cleanAnimatorValues)]
pub fn clean_animator_values_wasm(input_json: &str) -> String {
    let parsed: serde_json::Value =
        serde_json::from_str(input_json).unwrap_or(serde_json::Value::Null);
    serde_json::Value::Object(tuning::clean_values_map(&parsed)).to_string()
}

#[wasm_bindgen(js_name = resolveAnimatorValues)]
pub fn resolve_animator_values_wasm(preset: &str, custom_json: &str) -> String {
    let custom: Option<serde_json::Value> = serde_json::from_str(custom_json).ok();
    serde_json::Value::Object(tuning::resolved_values_map(preset, custom.as_ref())).to_string()
}

#[wasm_bindgen(js_name = shareAnimatorCode)]
pub fn share_animator_code_wasm(name: &str, source_json: &str) -> String {
    let parsed: serde_json::Value =
        serde_json::from_str(source_json).unwrap_or(serde_json::Value::Null);
    tuning::share_code(name, &parsed)
}

#[wasm_bindgen(js_name = parseAnimatorCode)]
pub fn parse_animator_code_wasm(code: &str) -> String {
    match tuning::parse_share_code(code) {
        Ok((name, values)) => serde_json::json!({ "name": name, "values": values }).to_string(),
        Err(error) => serde_json::json!({ "error": error }).to_string(),
    }
}

#[wasm_bindgen(js_name = randomizeAnimatorValues)]
pub fn randomize_animator_values_wasm(
    custom_json: &str,
    ids: Vec<String>,
    rolls: &[f64],
) -> String {
    let parsed: serde_json::Value =
        serde_json::from_str(custom_json).unwrap_or(serde_json::Value::Null);
    serde_json::Value::Object(tuning::randomize_values(&parsed, &ids, rolls)).to_string()
}

#[wasm_bindgen(js_name = headerColor)]
pub fn header_color_wasm(pixels: &[u8]) -> Vec<u8> {
    colors::header_color(pixels).to_vec()
}

#[wasm_bindgen(js_name = paletteTable)]
pub fn palette_table_wasm(
    palette: &str,
    custom_positions: &[f64],
    custom_colors: Vec<String>,
) -> Vec<u8> {
    colors::palette_table(palette, custom_positions, &custom_colors)
}

#[wasm_bindgen(js_name = songParts)]
pub fn song_parts_wasm() -> Vec<String> {
    song_parts::song_parts_list()
        .iter()
        .map(|&name| name.to_owned())
        .collect()
}

#[wasm_bindgen(js_name = songPart)]
pub fn song_part_wasm(header: &str) -> Option<String> {
    song_parts::song_part(header).map(str::to_owned)
}

#[wasm_bindgen(js_name = songSection)]
pub fn song_section_wasm(header: &str) -> String {
    let Some(section) = song_parts::song_section(header) else {
        return String::new();
    };
    let mut obj = serde_json::Map::new();
    obj.insert("part".into(), serde_json::Value::String(section.part));
    if let Some(singer) = section.singer {
        obj.insert("singer".into(), serde_json::Value::String(singer));
    }
    serde_json::Value::Object(obj).to_string()
}

#[wasm_bindgen(js_name = artistNames)]
pub fn artist_names_wasm(singer: &str) -> Vec<String> {
    song_parts::artist_names(singer)
}

#[wasm_bindgen(js_name = voicesOf)]
pub fn voices_of_wasm(singer: &str) -> Vec<String> {
    song_parts::voices_of(singer)
}

#[wasm_bindgen(js_name = singerList)]
pub fn singer_list_wasm(voices: Vec<String>) -> String {
    song_parts::singer_list(&voices)
}

#[wasm_bindgen(js_name = headingParts)]
pub fn heading_parts_wasm(singer: &str) -> String {
    serde_json::Value::Array(
        voice_colors::heading_parts(singer)
            .into_iter()
            .map(|part| serde_json::json!({ "name": part.name, "before": part.before }))
            .collect(),
    )
    .to_string()
}

#[wasm_bindgen(js_name = resolveSongVoices)]
pub fn resolve_song_voices_wasm(lines_json: &str) -> String {
    let parsed: Vec<serde_json::Value> = serde_json::from_str(lines_json).unwrap_or_default();
    let inputs: Vec<voice_colors::LineVoiceInput> = parsed
        .iter()
        .map(|entry| {
            let str_field = |key: &str| {
                entry
                    .get(key)
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_owned)
            };
            let words = entry
                .get("words")
                .and_then(serde_json::Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .map(|word| voice_colors::WordVoiceInput {
                            sung_by: word
                                .get("sung_by")
                                .and_then(serde_json::Value::as_str)
                                .map(str::to_owned),
                        })
                        .collect()
                })
                .unwrap_or_default();
            voice_colors::LineVoiceInput {
                section: str_field("section"),
                section_singer: str_field("section_singer"),
                sung_by: str_field("sung_by"),
                text: str_field("text"),
                words,
                voice_colors: entry
                    .get("voice_colors")
                    .and_then(serde_json::Value::as_object)
                    .map(|colors| {
                        colors
                            .iter()
                            .filter_map(|(name, color)| {
                                Some((name.clone(), color.as_str()?.to_owned()))
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            }
        })
        .collect();

    let resolved = voice_colors::resolve_song_voices(&inputs);
    serde_json::Value::Array(
        resolved
            .into_iter()
            .map(|line| {
                let mut obj = serde_json::Map::new();
                if let Some(rgb) = line.line_rgb {
                    obj.insert("lineRgb".into(), serde_json::Value::String(rgb));
                }
                if let Some(rgbs) = line.voice_rgbs {
                    obj.insert(
                        "voiceRgbs".into(),
                        serde_json::Value::Array(
                            rgbs.into_iter().map(serde_json::Value::String).collect(),
                        ),
                    );
                }
                if let Some(heading) = line.heading_voices {
                    obj.insert(
                        "headingVoices".into(),
                        serde_json::Value::Array(
                            heading
                                .into_iter()
                                .map(|v| {
                                    serde_json::json!({
                                        "name": v.name,
                                        "rgb": v.rgb,
                                        "before": v.before,
                                    })
                                })
                                .collect(),
                        ),
                    );
                }
                serde_json::Value::Object(obj)
            })
            .collect(),
    )
    .to_string()
}

#[wasm_bindgen(js_name = wordSyncDisplay)]
pub fn word_sync_display(lyrics: &str, duration_ms: f64, analysis: Option<String>) -> String {
    let audio = analysis.as_deref().and_then(audio::Audio::parse);
    with_lyrics(lyrics, |lyrics| {
        word_sync::display(lyrics, duration_ms, audio.as_ref())
    })
}

#[wasm_bindgen(js_name = convertToWordSync)]
pub fn convert_to_word_sync(lyrics: &str, duration_ms: f64) -> String {
    with_lyrics(lyrics, |lyrics| {
        word_sync::convert_to_word_sync(lyrics, duration_ms, None)
    })
}

#[wasm_bindgen(js_name = splitMergedWords)]
pub fn split_merged_words(lyrics: &str) -> String {
    with_lyrics(lyrics, word_sync::split_merged_words)
}

#[wasm_bindgen(js_name = extractBracketBacking)]
pub fn extract_bracket_backing(lyrics: &str) -> String {
    with_lyrics(lyrics, word_sync::extract_bracket_backing)
}

#[wasm_bindgen(js_name = needsWordSync)]
pub fn needs_word_sync(lyrics: &str, duration_ms: f64) -> bool {
    serde_json::from_str(lyrics)
        .is_ok_and(|lyrics| word_sync::needs_word_sync(&lyrics, duration_ms))
}

/// Units as [text, part of word, ...] pairs.
#[wasm_bindgen(js_name = splitUnits)]
pub fn split_units(text: &str) -> String {
    serde_json::Value::Array(
        word_sync::split_units(text)
            .into_iter()
            .map(|unit| serde_json::json!({ "text": unit.text, "partOfWord": unit.part_of_word }))
            .collect(),
    )
    .to_string()
}

/// Ranges as flat start, end pairs.
#[wasm_bindgen]
pub fn distribute(start: f64, end: f64, weights: Vec<f64>) -> Vec<f64> {
    word_sync::distribute(start, end, &weights)
        .into_iter()
        .flat_map(|range| [range.start, range.end])
        .collect()
}

#[wasm_bindgen(js_name = effectiveLineEnd)]
pub fn effective_line_end(lines: &str, index: usize) -> f64 {
    let lines: Vec<serde_json::Value> = serde_json::from_str(lines).unwrap_or_default();
    let lines: Vec<&serde_json::Value> = lines.iter().collect();
    if index >= lines.len() {
        return f64::NAN;
    }
    word_sync::effective_line_end(&lines, index, None)
}

#[cfg(test)]
mod tests {
    use super::Syllable;
    use super::motion::{self, *};

    fn line(start: f64, end: f64) -> Line {
        Line {
            start,
            end,
            ..Default::default()
        }
    }

    fn close(a: f64, b: f64, digits: i32) -> bool {
        (a - b).abs() < 10f64.powi(-digits) / 2.0
    }

    #[test]
    fn scroll_is_stable_through_retargets_at_any_refresh_rate() {
        let results: Vec<f64> = [30, 60, 144]
            .iter()
            .map(|&rate| {
                let (mut position, mut velocity) = (0.0, 0.0);
                for _ in 0..rate {
                    (position, velocity) =
                        step_scroll(position, velocity, 1000.0, 1.0 / rate as f64);
                }
                let before = position;
                (position, _) = step_scroll(position, velocity, 1100.0, 1.0 / rate as f64);
                assert!(position > before && position < 1100.0);
                before
            })
            .collect();
        let spread = results.iter().cloned().fold(f64::MIN, f64::max)
            - results.iter().cloned().fold(f64::MAX, f64::min);
        assert!(spread < 0.01);
    }

    #[test]
    fn curves_pass_through_their_points_without_kinks() {
        let curve = motion::Spline::new(&[(0.0, 0.95), (0.7, 1.0505), (1.0, 1.0)]);
        assert!(close(curve.at(0.0), 0.95, 2));
        assert!(close(curve.at(0.7), 1.0505, 2));
        assert!(close(curve.at(1.0), 1.0, 2));
        let mut x = 0.001;
        while x <= 1.0 {
            assert!((curve.at(x) - curve.at(x - 0.001)).abs() < 0.001);
            x += 0.001;
        }
    }

    #[test]
    fn springs_settle_at_their_goal_at_any_frame_rate() {
        for rate in [30, 60, 144] {
            let mut spring = motion::Spring::new(0.95, 0.88, 0.64);
            spring.goal = 1.0;
            for _ in 0..rate * 5 {
                spring.step(1.0 / rate as f64);
            }
            assert!(spring.asleep() && close(spring.position, 1.0, 2));
        }
    }

    #[test]
    fn unsung_rests_low_fill_sweeps_and_sung_settles() {
        let motion = Motion::default();
        assert_eq!(
            motion.word_goal(1000.0, 2000.0, 500.0),
            Goal {
                scale: 1.0,
                lift: 0.01,
                glow: 0.0,
                gradient: -20.0
            }
        );
        let singing = motion.word_goal(1000.0, 2000.0, 1700.0);
        assert!(close(singing.scale, 1.075, 2) && close(singing.gradient, 64.0, 2));
        assert!(close(
            motion.word_goal(1000.0, 2000.0, 1400.0).glow,
            1.4012,
            3
        ));
        assert!(close(
            motion.word_goal(1000.0, 2000.0, 1500.0).lift,
            -0.0353,
            4
        ));
    }

    #[test]
    fn sung_word_glides_to_rest_without_bouncing() {
        let mut syllable = Syllable::new(1000.0, 1400.0, false, 0, 0, 0, 1.0, false);
        let (mut time, mut lowest, mut smallest) = (900.0, f64::MIN, f64::MAX);
        while time < 4000.0 {
            syllable.step(time, 1.0 / 60.0, false);
            let values = syllable.values();
            if time >= 1400.0 {
                lowest = lowest.max(values[2]);
                smallest = smallest.min(values[1]);
            }
            time += 1000.0 / 60.0;
        }
        assert!(lowest <= 1e-6, "dipped below rest by {lowest}");
        assert!(smallest >= 1.0 - 1e-6, "shrank below rest to {smallest}");
    }

    #[test]
    fn held_word_pops_its_sung_letter() {
        let goals = Motion::default().letter_goals(1000.0, 2000.0, 1310.0, 4);
        assert!(goals[1].scale > goals[0].scale);
        assert_eq!(goals[0].gradient, 100.0);
        assert!(close(goals[2].scale, 1.0, 4) && goals[2].gradient == -20.0);
    }

    #[test]
    fn waiting_dots_only_in_long_gaps_without_any_vocals() {
        let mut background = line(2000.0, 6000.0);
        background.word_ends = vec![6000.0];
        let lines = [line(1000.0, 3000.0), background, line(10000.0, 12000.0)];
        assert_eq!(vocal_gap(&lines, 4000.0), None);
        assert_eq!(
            vocal_gap(&lines, 6500.0),
            Some(VocalGap {
                start: 6000.0,
                end: 10000.0,
                after: 1,
                opposite: 0.0
            })
        );
        assert_eq!(vocal_gaps(&lines).len(), 1);
    }

    #[test]
    fn no_waiting_dots_between_a_lead_and_the_backing_vocal_answering_it() {
        let mut answer = line(8000.0, 9000.0);
        answer.background = true;
        answer.attached = true;
        let mut lines = [line(1000.0, 3000.0), answer, line(13000.0, 14000.0)];
        assert_eq!(vocal_gap(&lines, 5000.0), None);
        let gap = vocal_gap(&lines, 10000.0).unwrap();
        assert_eq!((gap.start, gap.end, gap.after), (9000.0, 13000.0, 1));
        lines[1].attached = false;
        assert_eq!(vocal_gap(&lines, 5000.0).unwrap().after, 0);
    }

    #[test]
    fn flat_lines_round_trip() {
        let lines = lines_from_flat(&[
            0.0, 1000.0, 1.0, 0.0, 2.0, 400.0, 900.0, 2000.0, 3000.0, 0.0, 1.0, 0.0,
        ]);
        assert_eq!(lines.len(), 2);
        assert!(
            lines[0].opposite == 1.0
                && lines[1].background
                && lines[0].vocal_end() == 900.0
                && lines[1].vocal_end() == 3000.0
        );
    }

    #[test]
    fn syllables_join_unless_whitespace_separates_them() {
        assert_eq!(word_group_sizes(["Hel", "lo ", "world", "!"]), vec![2, 2]);
        assert_eq!(word_group_sizes(["a", " b"]), vec![1, 1]);
    }

    #[test]
    fn emphasis_needs_a_real_hold_without_spaces_or_rtl_text() {
        assert!(is_emphasis(0.0, 1200.0, "Ooh", false));
        assert!(!is_emphasis(0.0, 1200.0, "Ooh", true));
        assert!(!is_emphasis(0.0, 900.0, "Ooh", false));
        assert!(!is_emphasis(0.0, 1200.0, "a b", false));
        assert!(!is_emphasis(0.0, 1200.0, "שלום", false));
    }

    #[test]
    fn live_syllable_writes_fill_and_motion_then_rests() {
        let mut syllable = Syllable::new(1000.0, 2000.0, false, 0, 0, 0, 1.0, false);
        assert!(syllable.step(1500.0, 1.0 / 60.0, false));
        let values = syllable.values();
        assert!(values[0] > -20.0 && values[0] < 100.0);
        assert!(values[1] > 0.9 && values[3] >= 4.0);
        let mut awake = true;
        for _ in 0..600 {
            awake = syllable.step(5000.0, 1.0 / 60.0, false);
        }
        assert!(!awake && syllable.values()[0] == 100.0);
    }

    #[test]
    fn reduced_motion_only_fills() {
        let mut syllable = Syllable::new(1000.0, 2000.0, false, 0, 0, 0, 1.0, false);
        assert!(!syllable.step(1500.0, 1.0 / 60.0, true));
        let values = syllable.values();
        assert!(!values[0].is_nan() && values[1].is_nan() && values[2].is_nan());
    }
}

#[wasm_bindgen(js_name = parseWordFormat)]
pub fn parse_word_format(format: &str, source: &str) -> String {
    let lines = formats::Format::named(format)
        .map(|format| formats::parse(format, source))
        .unwrap_or_default();
    serde_json::Value::Array(lines.iter().map(formats::Line::to_json).collect()).to_string()
}

#[wasm_bindgen(js_name = exportLyrics)]
pub fn export_lyrics(format: &str, lines: &str) -> String {
    let lines: Vec<serde_json::Value> = serde_json::from_str(lines).unwrap_or_default();
    formats::Format::named(format)
        .map(|format| formats::export(format, &lines))
        .unwrap_or_default()
}

fn tap_fit(flat: &[f64]) -> Option<tempo::TapFit> {
    match *flat {
        [bpm, anchor, error_bpm] => Some(tempo::TapFit {
            bpm,
            anchor_ms: anchor.is_finite().then_some(anchor),
            error_bpm,
        }),
        _ => None,
    }
}

/// Taps as [at, wall, playing] triples; the fit as [bpm, anchor or NaN,
/// error], or nothing.
#[wasm_bindgen(js_name = fitTaps)]
pub fn fit_taps(taps: &[f64]) -> Vec<f64> {
    let taps: Vec<tempo::Tap> = taps
        .as_chunks::<3>()
        .0
        .iter()
        .map(|&[at, wall, playing]| tempo::Tap {
            at,
            wall,
            playing: playing != 0.0,
        })
        .collect();
    tempo::fit_taps(&taps).map_or_else(Vec::new, |fit| {
        vec![fit.bpm, fit.anchor_ms.unwrap_or(f64::NAN), fit.error_bpm]
    })
}

/// Onsets as [at, strength] pairs and a tap fit from `fitTaps`, or empty;
/// tempos as [bpm, offset, fitness] triples.
#[wasm_bindgen(js_name = findTempos)]
pub fn find_tempos(onsets: &[f64], hint: &[f64]) -> Vec<f64> {
    let onsets: Vec<tempo::Onset> = onsets
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[at, strength]| tempo::Onset { at, strength })
        .collect();
    tempo::find_tempos(&onsets, tap_fit(hint))
        .into_iter()
        .flat_map(|found| [found.bpm, found.offset_ms, found.fitness])
        .collect()
}
