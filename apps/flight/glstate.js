// The simulator asks WebGL for its own state about a thousand times a frame
// (which program is on, the viewport, which way is the front). Each question
// waits for the graphics process, which took 80% of a frame. The answers are
// kept here as they are set, and given back without asking.
export function keepState(gl) {
  if (!gl || gl.frunkState) return;
  gl.frunkState = true;
  const ask = gl.getParameter.bind(gl), known = new Map();
  const wrap = (name, note) => { const real = gl[name]; gl[name] = function (...args) { real.apply(gl, args); note(...args); }; };
  const units = new Map();   // texture unit -> its 2D texture

  known.set(gl.CURRENT_PROGRAM, ask(gl.CURRENT_PROGRAM));
  known.set(gl.VIEWPORT, ask(gl.VIEWPORT));
  known.set(gl.FRONT_FACE, ask(gl.FRONT_FACE));
  known.set(gl.ACTIVE_TEXTURE, ask(gl.ACTIVE_TEXTURE));
  for (const p of [gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB, gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA]) known.set(p, ask(p));

  // (a program that failed to link isn't taken into use, so only linked ones are noted)
  const linked = new WeakSet();
  const realUse = gl.useProgram;
  gl.useProgram = program => {
    realUse.call(gl, program);
    if (program && !linked.has(program)) {
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
      linked.add(program);
    }
    known.set(gl.CURRENT_PROGRAM, program);
  };
  wrap('linkProgram', program => linked.delete(program));
  wrap('viewport', (x, y, w, h) => known.set(gl.VIEWPORT, new Int32Array([x, y, w, h])));
  wrap('frontFace', mode => { if (mode === gl.CW || mode === gl.CCW) known.set(gl.FRONT_FACE, mode); });
  wrap('activeTexture', unit => known.set(gl.ACTIVE_TEXTURE, unit));
  wrap('bindTexture', (target, texture) => { if (target === gl.TEXTURE_2D) units.set(known.get(gl.ACTIVE_TEXTURE), texture); });
  wrap('deleteTexture', texture => { for (const [unit, t] of units) if (t === texture) units.set(unit, null); });
  const blend = (src, dst, srcAlpha = src, dstAlpha = dst) => {
    known.set(gl.BLEND_SRC_RGB, src); known.set(gl.BLEND_DST_RGB, dst);
    known.set(gl.BLEND_SRC_ALPHA, srcAlpha); known.set(gl.BLEND_DST_ALPHA, dstAlpha);
  };
  wrap('blendFunc', blend);
  wrap('blendFuncSeparate', blend);

  gl.getParameter = name => {
    if (name === gl.TEXTURE_BINDING_2D) return units.get(known.get(gl.ACTIVE_TEXTURE)) ?? null;
    return known.has(name) ? known.get(name) : ask(name);
  };
}
