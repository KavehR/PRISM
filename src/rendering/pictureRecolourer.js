/**
 * pictureRecolourer.js - A picture recoloured on the GPU into a canvas (Kaveh 2026-11-28, "Server Bitmap"). The stack
 * of draped pictures (WmsLayer's DrapeStack) composes its layers' images in a 2-D canvas, one picture to the terrain;
 * a layer recoloured on another ramp goes in through this small WebGL2 canvas of its own, drawn with the shaders'
 * rule (pictureScale.js recolourGlsl), nothing read back: on the CPU a 4096² composite took 0.4 s a draw and the page
 * stalled while its tiles came.
 *
 * @license MIT
 */
import { LONE_PICTURE_GLSL, LUT_SIZE, RAMP_WIDTH } from './pictureScale.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('PictureRecolourer');

const VERTEX = `#version 300 es
in vec2 corner;
out vec2 uv;
void main() {
    uv = corner * 0.5 + 0.5;
    gl_Position = vec4(corner, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D image;
uniform vec2 rc;
in vec2 uv;
out vec4 color;
${LONE_PICTURE_GLSL}
void main() {
    vec4 c = texture(image, uv);
    color = vec4(c.a > 0.0 ? pictureRecolour(c.rgb, rc) : c.rgb, c.a);
}`;

/** The one recolourer of the page, made on first use (again after its context was lost) */
let shared = null;
let failed = false;

function make() {
    const canvas = document.createElement('canvas');
    // Straight alpha in, straight alpha out: a 2-D canvas draws it as any picture
    const gl = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: false,
        preserveDrawingBuffer: true,
        antialias: false,
        depth: false,
        stencil: false,
    });
    if (!gl) throw new Error('no WebGL2');
    const shader = (type, source) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, source);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
        return s;
    };
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'link');
    gl.useProgram(program);
    // Two triangles over the canvas
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, 'corner');
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    const texture = (unit, target, name) => {
        const t = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(target, t);
        gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
        gl.uniform1i(gl.getUniformLocation(program, name), unit);
        return t;
    };
    const image = texture(0, gl.TEXTURE_2D, 'image');
    const lut = texture(1, gl.TEXTURE_3D, 'lut');
    const ramp = texture(2, gl.TEXTURE_2D, 'ramp');
    // An empty lookup until one is given (by brightness none is read)
    gl.activeTexture(gl.TEXTURE1);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RG8, 1, 1, 1, 0, gl.RG, gl.UNSIGNED_BYTE, new Uint8Array(2));
    return { canvas, gl, program, image, lut, ramp, rc: gl.getUniformLocation(program, 'rc'), lutOf: null };
}

/**
 * A picture recoloured on its layer's ramp, the shaders' rule
 * @param {HTMLCanvasElement|HTMLImageElement|ImageBitmap} picture
 * @param {{mode: number, lut: Uint8Array|null, ramp: Uint8Array}} recolour - Its scale (1 its legend's lookup, 2 its
 *   brightness), its lookup (LUT_SIZE³ × 2 bytes: pictureScale.js scaleLut) and its ramp (RAMP_WIDTH × 4 bytes)
 * @returns {HTMLCanvasElement|null} A canvas of the picture's size holding it recoloured until the next call; null
 *   without WebGL2 (the picture is then drawn as it is)
 */
export function recolourOnGpu(picture, { mode, lut, ramp }) {
    if (failed) return null;
    try {
        if (!shared || shared.gl.isContextLost()) shared = make();
    } catch (err) {
        failed = true;
        log.warn(`Pictures in a stack are drawn in their own colours: ${err.message}`);
        return null;
    }
    const s = shared;
    const gl = s.gl;
    const w = picture.width;
    const h = picture.height;
    if (!(w > 0 && h > 0)) return null;
    if (s.canvas.width !== w || s.canvas.height !== h) {
        s.canvas.width = w;
        s.canvas.height = h;
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    // The picture: its top row at the top (the drawing buffer's last row), its alpha straight
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (mode === 1 && lut && s.lutOf !== lut) {
        gl.activeTexture(gl.TEXTURE1);
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RG8, LUT_SIZE, LUT_SIZE, LUT_SIZE, 0, gl.RG, gl.UNSIGNED_BYTE, lut);
        s.lutOf = lut;
    }
    gl.activeTexture(gl.TEXTURE2);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, RAMP_WIDTH, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, ramp);
    gl.uniform2f(s.rc, mode, 0);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return s.canvas;
}
