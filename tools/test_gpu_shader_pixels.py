"""Render the shipped glass fragment shader into an RGBA framebuffer.

Requires Mesa EGL with llvmpipe and ModernGL (python -m pip install moderngl==5.12.0).
Run with: LIBGL_ALWAYS_SOFTWARE=1 python tools/test_gpu_shader_pixels.py
"""
from pathlib import Path


SHADER = (Path(__file__).resolve().parents[1] / "gnome-shell" /
          "vliq@wonderer.tech/vendor/liquid-glass/shaders/glass.frag")
WIDTH, HEIGHT = 64, 48
VERTEX = """#version 330
out vec4 cogl_tex_coord_in[1];
void main() {
    vec2 uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    cogl_tex_coord_in[0] = vec4(uv, 0.0, 1.0);
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}
"""
# Supply the inputs/outputs that Cogl normally injects. All geometry, material
# selection, coverage and color calculations come directly from glass.frag.
FRAGMENT_INTERFACE = """#version 330
#define texture2D texture
#define cogl_color_in vec4(1.0)
in vec4 cogl_tex_coord_in[1];
out vec4 cogl_color_out;
"""


def main():
    import moderngl

    ctx = moderngl.create_standalone_context(backend="egl")
    print(f"GL renderer: {ctx.info['GL_RENDERER']}")
    program = ctx.program(vertex_shader=VERTEX,
                          fragment_shader=FRAGMENT_INTERFACE + SHADER.read_text())
    quad = ctx.vertex_array(program, [])
    fbo = ctx.simple_framebuffer((WIDTH, HEIGHT), components=4)
    fbo.use()
    backdrop = ctx.texture((1, 1), 3, bytes([52, 84, 120]))
    backdrop.use(location=0)
    program["cogl_sampler1"] = 0

    # Neutral dark-blue backdrop and no drop shadow. A single bounded glass
    # card should leave the distant corners entirely untouched.
    uniforms = dict(padding=0, corner_radius=4, edge_smoothing=0.75,
                    ior=2.4, profile_shape_n=3.6, brightness=1, contrast=1,
                    saturation=1, early_exit_enabled=1, vliq_milky_opacity=0.24)
    for name, value in uniforms.items():
        program[name].value = value

    def render(resolution, bounds):
        values = (*resolution, *bounds)
        for name, value in zip(("resolution_x", "resolution_y", "dock_x",
                                "dock_y", "dock_w", "dock_h"), values, strict=True):
            program[name].value = value
        fbo.clear(0, 0, 0, 0)
        quad.render(mode=moderngl.TRIANGLE_STRIP, vertices=4)
        return fbo.read(components=4)

    for mode, frost, milky in (("Liquid", 0, 0), ("Frosted", 0.78, 0), ("Milky", 0, 1)):
        program["vliq_frost_amount"].value = frost
        program["vliq_milky_mode"].value = milky
        bounds = (10, 10, 14, 8)
        for resolution, shape in (((0, 0), (0, 0, 0, 0)), ((0, HEIGHT), bounds),
                                  ((WIDTH, HEIGHT), (0, 0, 0, 0))):
            pixels = render(resolution, shape)
            assert not any(pixels), f"{mode} painted before geometry was ready: {resolution}, {shape}"

        pixels = render((WIDTH, HEIGHT), bounds)
        center = 4 * (14 * WIDTH + 17)
        expected_alpha = 61 if milky else 255
        assert pixels[center + 3] == expected_alpha, f"{mode} lost glass at the center"
        for corner in (0, WIDTH - 1, (HEIGHT - 1) * WIDTH, WIDTH * HEIGHT - 1):
            assert pixels[4 * corner:4 * corner + 4] == bytes(4), f"{mode} painted corner {corner}"
        # Orb and Quick Settings supply regions instead of a single dock rect.
        program["multi_region_mode"].value = 1
        program["region_count"].value = 0
        empty = (0, 0, 0, 0)
        assert not any(render((WIDTH, HEIGHT), empty)), f"{mode} painted an empty region list"
        for name, value in zip(("region_x", "region_y", "region_w", "region_h"), bounds, strict=True):
            field = program[name]
            field.value = [value] + [0] * (field.array_length - 1)
        program["region_count"].value = 1
        regions = render((WIDTH, HEIGHT), empty)
        assert regions[center + 3] == expected_alpha and regions[-4:] == bytes(4), mode
        program["multi_region_mode"].value = 0
        covered = sum(alpha > 0 for alpha in pixels[3::4])
        print(f"{mode}: initial frame fully transparent, valid card covered {covered}/{WIDTH * HEIGHT} pixels")


if __name__ == "__main__":
    main()
