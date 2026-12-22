import type { Frame } from "./tiff";

const VERTEX = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0;
  uv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp usampler2D;
uniform usampler2D image;
uniform vec2 range;
in vec2 uv;
out vec4 color;
void main() {
  ivec2 size = textureSize(image, 0);
  ivec2 p = clamp(ivec2(uv * vec2(size)), ivec2(0), size - 1);
  float v = float(texelFetch(image, p, 0).r);
  color = vec4(vec3(clamp((v - range.x) / max(range.y - range.x, 1.0), 0.0, 1.0)), 1.0);
}`;

/** Draws 16-bit frames with contrast applied on the GPU. */
export class Viewer {
  readonly #gl: WebGL2RenderingContext;
  readonly #range: WebGLUniformLocation | null;
  #width = 0;
  #height = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
    if (!gl) throw new Error("This browser doesn't support WebGL2, which the viewer needs.");
    this.#gl = gl;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Viewer shader failed: ${gl.getProgramInfoLog(program)}`);
    }
    gl.useProgram(program);
    this.#range = gl.getUniformLocation(program, "range");
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
  }

  setFrame({ width, height, data }: Frame) {
    const gl = this.#gl;
    if (width !== this.#width || height !== this.#height) {
      this.#width = this.canvas.width = width;
      this.#height = this.canvas.height = height;
      gl.viewport(0, 0, width, height);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, width, height, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, data);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED_INTEGER, gl.UNSIGNED_SHORT, data);
    }
  }

  draw(low: number, high: number) {
    this.#gl.uniform2f(this.#range, low, high);
    this.#gl.drawArrays(this.#gl.TRIANGLES, 0, 3);
  }
}
