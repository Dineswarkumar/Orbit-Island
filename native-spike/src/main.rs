#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::time::{Duration, Instant};

use eframe::egui::{
    self, Color32, CornerRadius, FontId, Pos2, Rect, Sense, Stroke, StrokeKind, Vec2,
    ViewportBuilder, ViewportCommand, epaint::Mesh,
};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

const WINDOW_W: f32 = 860.0;
const WINDOW_H: f32 = 188.0;

const COMPACT_W: f32 = 188.0;
const COMPACT_H: f32 = 40.0;
const EXPANDED_W: f32 = 368.0;
const EXPANDED_H: f32 = 164.0;

/// Critically-damped spring solver for smooth, zero-overshoot UI transitions.
#[derive(Debug, Clone, Copy)]
struct Spring {
    value: f32,
    velocity: f32,
    target: f32,
    stiffness: f32,
}

impl Spring {
    fn new(initial: f32, stiffness: f32) -> Self {
        Self {
            value: initial,
            velocity: 0.0,
            target: initial,
            stiffness,
        }
    }

    fn set_target(&mut self, target: f32) {
        self.target = target;
    }

    /// Advances the spring by `dt` seconds. Returns `true` if still animating.
    fn step(&mut self, dt: f32) -> bool {
        if self.is_settled() {
            self.value = self.target;
            self.velocity = 0.0;
            return false;
        }

        // Sub-step to keep integration unconditionally stable even after long idle gaps.
        let clamped_dt = dt.clamp(0.0005, 1.0 / 30.0);
        let sub_steps = 4;
        let h = clamped_dt / sub_steps as f32;
        let damping = 2.0 * self.stiffness.sqrt();

        for _ in 0..sub_steps {
            let accel = self.stiffness * (self.target - self.value) - damping * self.velocity;
            self.velocity += accel * h;
            self.value += self.velocity * h;
        }

        if self.is_settled() {
            self.value = self.target;
            self.velocity = 0.0;
            false
        } else {
            true
        }
    }

    fn is_settled(&self) -> bool {
        (self.target - self.value).abs() < 0.05 && self.velocity.abs() < 0.05
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GlassTone {
    Dark,
    Light,
}

impl GlassTone {
    fn toggle(self) -> Self {
        match self {
            Self::Dark => Self::Light,
            Self::Light => Self::Dark,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Dark => "Dark",
            Self::Light => "Light",
        }
    }
}

#[cfg(target_os = "windows")]
mod win32 {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Dwm::{
        DWMNCRP_DISABLED, DWMWA_NCRENDERING_POLICY, DWMWA_WINDOW_CORNER_PREFERENCE,
        DWMWCP_DONOTROUND, DwmSetWindowAttribute,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        CreateRoundRectRgn, DeleteObject, HGDIOBJ, HRGN, SetWindowRgn,
    };
    use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress, LoadLibraryA};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DefWindowProcW, GWL_EXSTYLE, GWL_STYLE, GetSystemMetrics, GetWindowLongW, SM_CXSCREEN,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SetWindowLongW,
        SetWindowPos, SetWindowTextW, WS_BORDER, WS_CAPTION, WS_DLGFRAME, WS_EX_CLIENTEDGE,
        WS_EX_DLGMODALFRAME, WS_EX_STATICEDGE, WS_EX_WINDOWEDGE, WS_MAXIMIZEBOX, WS_MINIMIZEBOX,
        WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };

    pub fn primary_screen_width_px() -> i32 {
        unsafe { GetSystemMetrics(SM_CXSCREEN) }
    }

    /// Applies Orbit's Win32 frameless styles, DWM non-client disabling, and subclassing.
    pub fn enforce_frameless(hwnd: HWND) {
        unsafe {
            let empty_title: [u16; 1] = [0];
            SetWindowTextW(hwnd, empty_title.as_ptr());

            let current_style = GetWindowLongW(hwnd, GWL_STYLE);
            let stripped_style = (current_style | WS_POPUP as i32)
                & !(WS_CAPTION as i32
                    | WS_THICKFRAME as i32
                    | WS_MINIMIZEBOX as i32
                    | WS_MAXIMIZEBOX as i32
                    | WS_SYSMENU as i32
                    | WS_BORDER as i32
                    | WS_DLGFRAME as i32);
            if current_style != stripped_style {
                SetWindowLongW(hwnd, GWL_STYLE, stripped_style);
            }

            let current_ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
            let stripped_ex_style = current_ex_style
                & !(WS_EX_WINDOWEDGE as i32
                    | WS_EX_CLIENTEDGE as i32
                    | WS_EX_STATICEDGE as i32
                    | WS_EX_DLGMODALFRAME as i32);
            if current_ex_style != stripped_ex_style {
                SetWindowLongW(hwnd, GWL_EXSTYLE, stripped_ex_style);
            }

            let nc_policy = DWMNCRP_DISABLED;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_NCRENDERING_POLICY as u32,
                &nc_policy as *const _ as *const _,
                std::mem::size_of_val(&nc_policy) as u32,
            );

            let corner_pref = DWMWCP_DONOTROUND;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                &corner_pref as *const _ as *const _,
                std::mem::size_of_val(&corner_pref) as u32,
            );

            // 34 = DWMWA_BORDER_COLOR, 35 = DWMWA_CAPTION_COLOR, 36 = DWMWA_TEXT_COLOR
            // 0xFFFFFFFE = DWMWA_COLOR_NONE
            let color_none = 0xFFFFFFFEu32;
            for attr in [34u32, 35u32, 36u32] {
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    attr,
                    &color_none as *const _ as *const _,
                    std::mem::size_of_val(&color_none) as u32,
                );
            }

            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED | SWP_NOACTIVATE,
            );

            install_island_subclass(hwnd);
        }
    }

    fn install_island_subclass(hwnd: HWND) {
        unsafe {
            let comctl32 = LoadLibraryA(b"comctl32.dll\0".as_ptr());
            if !comctl32.is_null() {
                if let Some(set_subclass) = GetProcAddress(comctl32, b"SetWindowSubclass\0".as_ptr())
                {
                    type SetWindowSubclassFn = unsafe extern "system" fn(
                        HWND,
                        unsafe extern "system" fn(HWND, u32, usize, isize, usize, usize) -> isize,
                        usize,
                        usize,
                    ) -> i32;
                    let func: SetWindowSubclassFn = std::mem::transmute(set_subclass);
                    const SUBCLASS_ID: usize = 0x08B17; // "ORBIT"
                    func(hwnd, island_subclass_proc, SUBCLASS_ID, 0);
                }
            }
        }
    }

    unsafe extern "system" fn island_subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: usize,
        lparam: isize,
        _uid_subclass: usize,
        _ref_data: usize,
    ) -> isize {
        const WM_NCACTIVATE: u32 = 0x0086;
        const WM_NCPAINT: u32 = 0x0085;
        const WM_ERASEBKGND: u32 = 0x0014;

        match msg {
            WM_NCACTIVATE => 1,
            WM_NCPAINT => 0,
            WM_ERASEBKGND => 1,
            _ => unsafe {
                let comctl32 = GetModuleHandleA(b"comctl32.dll\0".as_ptr());
                if !comctl32.is_null() {
                    if let Some(def_proc) = GetProcAddress(comctl32, b"DefSubclassProc\0".as_ptr()) {
                        type DefSubclassProcFn =
                            unsafe extern "system" fn(HWND, u32, usize, isize) -> isize;
                        let func: DefSubclassProcFn = std::mem::transmute(def_proc);
                        return func(hwnd, msg, wparam, lparam);
                    }
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            },
        }
    }

    /// Updates the native Win32 hit-test / click-through rounded pill region around the visible capsule.
    pub fn apply_pill_region(hwnd: HWND, bounds: (i32, i32, i32, i32, i32)) {
        let (x1, y1, x2, y2, corner_d) = bounds;
        unsafe {
            let region = CreateRoundRectRgn(x1, y1, x2, y2, corner_d, corner_d);
            if !region.is_null() {
                let ok = SetWindowRgn(hwnd, region as HRGN, 1);
                if ok == 0 {
                    DeleteObject(region as HGDIOBJ);
                }
            }
        }
    }
}

struct SpikeApp {
    expanded: bool,
    tone: GlassTone,
    width: Spring,
    height: Spring,
    expand_t: Spring,
    tilt_x: Spring,
    tilt_y: Spring,
    last_frame: Instant,
    start_time: Instant,
    smoke_exit_ms: Option<u64>,
    #[cfg(target_os = "windows")]
    hwnd: Option<isize>,
    last_region: Option<(i32, i32, i32, i32, i32)>,
}

impl SpikeApp {
    fn new(cc: &eframe::CreationContext<'_>, smoke_exit_ms: Option<u64>) -> Self {
        #[cfg(target_os = "windows")]
        let hwnd = cc.window_handle().ok().and_then(|wh| match wh.as_raw() {
            RawWindowHandle::Win32(h) => {
                let raw = h.hwnd.get();
                win32::enforce_frameless(raw as windows_sys::Win32::Foundation::HWND);
                Some(raw)
            }
            _ => None,
        });

        if let Some(ms) = smoke_exit_ms {
            let ctx = cc.egui_ctx.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(ms));
                ctx.send_viewport_cmd(ViewportCommand::Close);
                ctx.request_repaint();
            });
        }

        let mut app = Self {
            expanded: false,
            tone: GlassTone::Dark,
            width: Spring::new(COMPACT_W, 380.0),
            height: Spring::new(COMPACT_H, 380.0),
            expand_t: Spring::new(0.0, 340.0),
            tilt_x: Spring::new(0.0, 420.0),
            tilt_y: Spring::new(0.0, 420.0),
            last_frame: Instant::now(),
            start_time: Instant::now(),
            smoke_exit_ms,
            #[cfg(target_os = "windows")]
            hwnd,
            last_region: None,
        };
        app.sync_window_region(cc.egui_ctx.pixels_per_point());
        app
    }

    fn toggle_expanded(&mut self) {
        self.expanded = !self.expanded;
        if self.expanded {
            self.width.set_target(EXPANDED_W);
            self.height.set_target(EXPANDED_H);
            self.expand_t.set_target(1.0);
        } else {
            self.width.set_target(COMPACT_W);
            self.height.set_target(COMPACT_H);
            self.expand_t.set_target(0.0);
        }
    }

    fn sync_window_region(&mut self, scale: f32) {
        #[cfg(target_os = "windows")]
        if let Some(hwnd) = self.hwnd {
            let w = self.width.value;
            let h = self.height.value;
            let corner = 40.0 + 16.0 * self.expand_t.value.clamp(0.0, 1.0);
            // 4px breathing clearance on sides and bottom for anti-aliased rim, shadow, and hover tilt.
            let x1_f = (WINDOW_W - w) * 0.5 - 6.0;
            let x2_f = (WINDOW_W + w) * 0.5 + 6.0;
            let y1_f = 0.0f32;
            let y2_f = h + 14.0;

            let bounds = (
                (x1_f * scale).round() as i32,
                (y1_f * scale).round() as i32,
                (x2_f * scale).round() as i32 + 1,
                (y2_f * scale).round() as i32 + 1,
                (corner * scale).round() as i32,
            );
            if self.last_region != Some(bounds) {
                win32::apply_pill_region(hwnd as windows_sys::Win32::Foundation::HWND, bounds);
                self.last_region = Some(bounds);
            }
        }
        #[cfg(not(target_os = "windows"))]
        let _ = scale;
    }
}

/// Paints a smooth vertical linear gradient inside a rounded rectangle via tessellated mesh.
fn paint_vertical_gradient_rect(
    painter: &egui::Painter,
    rect: Rect,
    radius: f32,
    top_color: Color32,
    bottom_color: Color32,
) {
    let r = radius.min(rect.width() * 0.5).min(rect.height() * 0.5);
    let shape = egui::Shape::rect_filled(rect, CornerRadius::same(r.round() as u8), Color32::WHITE);
    let mut mesh = Mesh::default();
    let tessellator_opts = egui::epaint::TessellationOptions::default();
    let mut tess = egui::epaint::Tessellator::new(
        painter.ctx().pixels_per_point(),
        tessellator_opts,
        [1, 1],
        vec![],
    );
    tess.tessellate_shape(shape, &mut mesh);

    let h = rect.height().max(1.0);
    for v in &mut mesh.vertices {
        let t = ((v.pos.y - rect.top()) / h).clamp(0.0, 1.0);
        v.color = lerp_color(top_color, bottom_color, t);
    }
    painter.add(egui::Shape::mesh(mesh));
}

fn lerp_color(a: Color32, b: Color32, t: f32) -> Color32 {
    let inv = 1.0 - t;
    Color32::from_rgba_unmultiplied(
        (a.r() as f32 * inv + b.r() as f32 * t).round() as u8,
        (a.g() as f32 * inv + b.g() as f32 * t).round() as u8,
        (a.b() as f32 * inv + b.b() as f32 * t).round() as u8,
        (a.a() as f32 * inv + b.a() as f32 * t).round() as u8,
    )
}

impl eframe::App for SpikeApp {
    fn clear_color(&self, _visuals: &egui::Visuals) -> [f32; 4] {
        [0.0, 0.0, 0.0, 0.0]
    }

    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();

        if let Some(ms) = self.smoke_exit_ms
            && self.start_time.elapsed() >= Duration::from_millis(ms)
        {
            ctx.send_viewport_cmd(ViewportCommand::Close);
            return;
        }

        if ctx.input(|i| i.key_pressed(egui::Key::Space) || i.key_pressed(egui::Key::Enter)) {
            self.toggle_expanded();
        }
        if ctx.input(|i| i.key_pressed(egui::Key::T)) {
            self.tone = self.tone.toggle();
        }
        if ctx.input(|i| i.key_pressed(egui::Key::Escape)) {
            ctx.send_viewport_cmd(ViewportCommand::Close);
            return;
        }

        let now = Instant::now();
        let dt = now.duration_since(self.last_frame).as_secs_f32();
        self.last_frame = now;

        let mut animating = false;
        animating |= self.width.step(dt);
        animating |= self.height.step(dt);
        animating |= self.expand_t.step(dt);

        let w = self.width.value;
        let h = self.height.value;
        let base_rect = Rect::from_min_size(Pos2::new((WINDOW_W - w) * 0.5, 4.0), Vec2::new(w, h));

        // Pointer hover tilt target based on cursor offset relative to pill center.
        let pointer_pos = ctx.input(|i| i.pointer.hover_pos());
        if let Some(pos) = pointer_pos
            && base_rect.expand(4.0).contains(pos)
        {
            let nx = ((pos.x - base_rect.center().x) / (w * 0.5)).clamp(-1.0, 1.0);
            let ny = ((pos.y - base_rect.center().y) / (h * 0.5)).clamp(-1.0, 1.0);
            self.tilt_x.set_target(nx * 2.5);
            self.tilt_y.set_target(ny * 1.5);
        } else {
            self.tilt_x.set_target(0.0);
            self.tilt_y.set_target(0.0);
        }

        animating |= self.tilt_x.step(dt);
        animating |= self.tilt_y.step(dt);

        self.sync_window_region(ctx.pixels_per_point());

        let pill_rect = base_rect.translate(Vec2::new(self.tilt_x.value, self.tilt_y.value));
        let radius = 20.0 + 8.0 * self.expand_t.value.clamp(0.0, 1.0);
        let corner_u8 = radius.round().clamp(0.0, 255.0) as u8;
        let rounding = CornerRadius::same(corner_u8);

        let painter = ui.painter();

        // 1. Soft layered outer drop shadow (stays inside the 4-6px Win32 region margin).
        let shadow_layers: &[(f32, f32, u8)] = match self.tone {
            GlassTone::Dark => &[(5.0, 4.0, 16), (3.0, 2.5, 28), (1.2, 1.0, 46)],
            GlassTone::Light => &[(5.0, 4.0, 10), (3.0, 2.5, 18), (1.2, 1.0, 30)],
        };
        for &(spread, y_off, alpha) in shadow_layers {
            let s_rect = pill_rect.expand(spread).translate(Vec2::new(0.0, y_off));
            let s_round = CornerRadius::same((radius + spread).round().clamp(0.0, 255.0) as u8);
            painter.rect_filled(
                s_rect,
                s_round,
                Color32::from_rgba_unmultiplied(8, 12, 24, alpha),
            );
        }

        // 2. Liquid-glass scrim (tone-aware vertical gradient).
        let (scrim_top, scrim_bot) = match self.tone {
            GlassTone::Dark => (
                Color32::from_rgba_unmultiplied(16, 21, 34, 195),
                Color32::from_rgba_unmultiplied(8, 11, 20, 212),
            ),
            GlassTone::Light => (
                Color32::from_rgba_unmultiplied(248, 251, 255, 205),
                Color32::from_rgba_unmultiplied(232, 240, 252, 218),
            ),
        };
        paint_vertical_gradient_rect(painter, pill_rect, radius, scrim_top, scrim_bot);

        // 3. Top light falloff / sheen band for volume.
        let sheen_rect = Rect::from_min_max(
            pill_rect.min,
            Pos2::new(pill_rect.max.x, pill_rect.min.y + pill_rect.height() * 0.48),
        );
        let (sheen_top, sheen_bot) = match self.tone {
            GlassTone::Dark => (
                Color32::from_rgba_unmultiplied(255, 255, 255, 38),
                Color32::from_rgba_unmultiplied(255, 255, 255, 0),
            ),
            GlassTone::Light => (
                Color32::from_rgba_unmultiplied(255, 255, 255, 105),
                Color32::from_rgba_unmultiplied(255, 255, 255, 0),
            ),
        };
        paint_vertical_gradient_rect(painter, sheen_rect, radius, sheen_top, sheen_bot);

        // 4. Specular rim highlight + subtle outer dark hairline.
        let (rim_color, hairline_color, text_primary, text_muted, accent) = match self.tone {
            GlassTone::Dark => (
                Color32::from_rgba_unmultiplied(255, 255, 255, 92),
                Color32::from_rgba_unmultiplied(0, 0, 0, 96),
                Color32::from_rgb(248, 250, 252),
                Color32::from_rgba_unmultiplied(203, 213, 225, 190),
                Color32::from_rgb(56, 189, 248),
            ),
            GlassTone::Light => (
                Color32::from_rgba_unmultiplied(255, 255, 255, 210),
                Color32::from_rgba_unmultiplied(15, 23, 42, 46),
                Color32::from_rgb(15, 23, 42),
                Color32::from_rgba_unmultiplied(51, 65, 85, 200),
                Color32::from_rgb(37, 99, 235),
            ),
        };
        painter.rect_stroke(
            pill_rect,
            rounding,
            Stroke::new(1.2, rim_color),
            StrokeKind::Inside,
        );
        painter.rect_stroke(
            pill_rect.expand(0.6),
            rounding,
            Stroke::new(0.8, hairline_color),
            StrokeKind::Outside,
        );

        // 5. Pill interior content & click interaction.
        let pill_resp = ui.interact(pill_rect, ui.id().with("orbit_pill"), Sense::click());
        let mut child_ui = ui.new_child(
            egui::UiBuilder::new()
                .max_rect(pill_rect.shrink2(Vec2::new(14.0, 8.0)))
                .layout(egui::Layout::top_down(egui::Align::LEFT)),
        );

        let mut clicked_tone = false;
        let mut clicked_close = false;

        child_ui.horizontal(|ui| {
            ui.set_height(24.0);
            let (dot_rect, _) = ui.allocate_exact_size(Vec2::splat(10.0), Sense::hover());
            ui.painter().circle_filled(dot_rect.center(), 4.5, accent);
            ui.add_space(4.0);
            ui.label(
                egui::RichText::new("ORBIT")
                    .font(FontId::proportional(13.0))
                    .strong()
                    .color(text_primary),
            );
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if self.expand_t.value > 0.35 {
                    if ui
                        .small_button(egui::RichText::new("X").color(text_muted))
                        .clicked()
                    {
                        clicked_close = true;
                    }
                    if ui
                        .small_button(
                            egui::RichText::new(self.tone.label()).color(text_primary),
                        )
                        .clicked()
                    {
                        clicked_tone = true;
                    }
                } else {
                    ui.label(
                        egui::RichText::new("glow spike")
                            .font(FontId::proportional(11.5))
                            .color(text_muted),
                    );
                }
            });
        });

        if self.expand_t.value > 0.45 {
            child_ui.add_space(10.0);
            child_ui.label(
                egui::RichText::new("Native eframe + glow liquid-glass shell")
                    .font(FontId::proportional(13.0))
                    .color(text_primary),
            );
            child_ui.add_space(4.0);
            child_ui.label(
                egui::RichText::new("Click pill or press Space to collapse • T toggles tone")
                    .font(FontId::proportional(11.5))
                    .color(text_muted),
            );
            child_ui.add_space(12.0);
            child_ui.horizontal(|ui| {
                let chip_bg = match self.tone {
                    GlassTone::Dark => Color32::from_rgba_unmultiplied(255, 255, 255, 20),
                    GlassTone::Light => Color32::from_rgba_unmultiplied(15, 23, 42, 16),
                };
                egui::Frame::new()
                    .fill(chip_bg)
                    .corner_radius(CornerRadius::same(10))
                    .inner_margin(egui::Margin::symmetric(10, 6))
                    .show(ui, |ui| {
                        ui.label(
                            egui::RichText::new("0% idle CPU • SetWindowRgn click-through")
                                .font(FontId::proportional(11.5))
                                .color(text_muted),
                        );
                    });
            });
        }

        if clicked_close {
            ctx.send_viewport_cmd(ViewportCommand::Close);
        } else if clicked_tone {
            self.tone = self.tone.toggle();
            ctx.request_repaint();
        } else if pill_resp.clicked() {
            self.toggle_expanded();
            animating = true;
        }

        if animating {
            ctx.request_repaint();
        }
    }
}

fn parse_smoke_exit_ms() -> Option<u64> {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--smoke-exit-ms" {
            if let Some(val) = args.next()
                && let Ok(ms) = val.parse::<u64>()
            {
                return Some(ms);
            }
        } else if let Some(rest) = arg.strip_prefix("--smoke-exit-ms=")
            && let Ok(ms) = rest.parse::<u64>()
        {
            return Some(ms);
        }
    }
    None
}

fn initial_window_x() -> f32 {
    #[cfg(target_os = "windows")]
    {
        let screen_w = win32::primary_screen_width_px() as f32;
        if screen_w > WINDOW_W {
            return (screen_w - WINDOW_W) * 0.5;
        }
    }
    0.0
}

fn main() -> eframe::Result {
    let smoke_exit_ms = parse_smoke_exit_ms();
    let start_x = initial_window_x();

    let native_options = eframe::NativeOptions {
        renderer: eframe::Renderer::Glow,
        persist_window: false,
        viewport: ViewportBuilder::default()
            .with_title("")
            .with_inner_size([WINDOW_W, WINDOW_H])
            .with_position([start_x, 0.0])
            .with_decorations(false)
            .with_transparent(true)
            .with_always_on_top()
            .with_resizable(false)
            .with_has_shadow(false)
            .with_taskbar(false),
        ..Default::default()
    };

    eframe::run_native(
        "orbit-native-spike",
        native_options,
        Box::new(move |cc| Ok(Box::new(SpikeApp::new(cc, smoke_exit_ms)))),
    )
}
