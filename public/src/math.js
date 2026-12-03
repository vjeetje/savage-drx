// 3D Math, Matrix4 (column-major WebGL2), Orthographic Shadow Projection, Raycast & Noise utilities

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1), 0, 1);
  return t * t * (3 - 2 * t);
}

export function dist2D(ax, az, bx, bz) {
  return Math.hypot(bx - ax, bz - az);
}

export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Fast deterministic 2D hash & value noise for terrain & procedural PBR textures
export function hash2i(ix, iz) {
  let n = (ix * 374761393 + iz * 668265263) | 0;
  n = ((n ^ (n >>> 13)) * 1274126177) | 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

export function valueNoise2D(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2i(ix, iz);
  const b = hash2i(ix + 1, iz);
  const c = hash2i(ix, iz + 1);
  const d = hash2i(ix + 1, iz + 1);

  return lerp(lerp(a, b, ux), lerp(c, d, ux), uz);
}

export const Mat4 = {
  create() {
    const out = new Float32Array(16);
    out[0] = 1;
    out[5] = 1;
    out[10] = 1;
    out[15] = 1;
    return out;
  },

  identity(out) {
    out.fill(0);
    out[0] = 1;
    out[5] = 1;
    out[10] = 1;
    out[15] = 1;
    return out;
  },

  multiply(out, a, b) {
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

    for (let c = 0; c < 4; c++) {
      const i = c * 4;
      const b0 = b[i], b1 = b[i + 1], b2 = b[i + 2], b3 = b[i + 3];
      out[i]     = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
      out[i + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
      out[i + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
      out[i + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
    }
    return out;
  },

  perspective(out, fovy, aspect, near, far) {
    const f = 1.0 / Math.tan(fovy / 2);
    out.fill(0);
    out[0] = f / aspect;
    out[5] = f;
    out[11] = -1;
    const nf = 1 / (near - far);
    out[10] = (far + near) * nf;
    out[14] = 2 * far * near * nf;
    return out;
  },

  ortho(out, left, right, bottom, top, near, far) {
    const lr = 1 / (left - right);
    const bt = 1 / (bottom - top);
    const nf = 1 / (near - far);
    out.fill(0);
    out[0] = -2 * lr;
    out[5] = -2 * bt;
    out[10] = 2 * nf;
    out[12] = (left + right) * lr;
    out[13] = (top + bottom) * bt;
    out[14] = (far + near) * nf;
    out[15] = 1;
    return out;
  },

  lookAt(out, eyeX, eyeY, eyeZ, centerX, centerY, centerZ, upX, upY, upZ) {
    let z0 = eyeX - centerX;
    let z1 = eyeY - centerY;
    let z2 = eyeZ - centerZ;
    let len = Math.hypot(z0, z1, z2);
    if (len < 1e-6) return Mat4.identity(out);
    z0 /= len; z1 /= len; z2 /= len;

    let x0 = upY * z2 - upZ * z1;
    let x1 = upZ * z0 - upX * z2;
    let x2 = upX * z1 - upY * z0;
    len = Math.hypot(x0, x1, x2);
    if (len < 1e-6) {
      x0 = 1; x1 = 0; x2 = 0;
    } else {
      x0 /= len; x1 /= len; x2 /= len;
    }

    const y0 = z1 * x2 - z2 * x1;
    const y1 = z2 * x0 - z0 * x2;
    const y2 = z0 * x1 - z1 * x0;

    out[0] = x0; out[1] = y0; out[2] = z0; out[3] = 0;
    out[4] = x1; out[5] = y1; out[6] = z1; out[7] = 0;
    out[8] = x2; out[9] = y2; out[10] = z2; out[11] = 0;
    out[12] = -(x0 * eyeX + x1 * eyeY + x2 * eyeZ);
    out[13] = -(y0 * eyeX + y1 * eyeY + y2 * eyeZ);
    out[14] = -(z0 * eyeX + z1 * eyeY + z2 * eyeZ);
    out[15] = 1;
    return out;
  },

  fromTranslationRotationScale(out, tx, ty, tz, yaw, pitch, roll, sx, sy, sz) {
    const cy = Math.cos(yaw), syaw = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);

    const r00 = cy * cr + syaw * sp * sr;
    const r01 = cp * sr;
    const r02 = -syaw * cr + cy * sp * sr;

    const r10 = -cy * sr + syaw * sp * cr;
    const r11 = cp * cr;
    const r12 = syaw * sr + cy * sp * cr;

    const r20 = syaw * cp;
    const r21 = -sp;
    const r22 = cy * cp;

    out[0] = r00 * sx; out[1] = r01 * sx; out[2] = r02 * sx; out[3] = 0;
    out[4] = r10 * sy; out[5] = r11 * sy; out[6] = r12 * sy; out[7] = 0;
    out[8] = r20 * sz; out[9] = r21 * sz; out[10] = r22 * sz; out[11] = 0;
    out[12] = tx;      out[13] = ty;      out[14] = tz;      out[15] = 1;
    return out;
  },

  invert(out, a) {
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

    const b00 = a00 * a11 - a01 * a10;
    const b01 = a00 * a12 - a02 * a10;
    const b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11;
    const b04 = a01 * a13 - a03 * a11;
    const b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30;
    const b07 = a20 * a32 - a22 * a30;
    const b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31;
    const b10 = a21 * a33 - a23 * a31;
    const b11 = a22 * a33 - a23 * a32;

    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return null;
    det = 1.0 / det;

    out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
    out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
    out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
    out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
    out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
    out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
    out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
    out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
    out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
    out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
    out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
    out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
    out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
    out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
    out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
    out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
    return out;
  },
};

export function projectToScreen(vpMat, x, y, z, screenW, screenH) {
  const cx = vpMat[0] * x + vpMat[4] * y + vpMat[8] * z + vpMat[12];
  const cy = vpMat[1] * x + vpMat[5] * y + vpMat[9] * z + vpMat[13];
  const cw = vpMat[3] * x + vpMat[7] * y + vpMat[11] * z + vpMat[15];
  if (cw <= 0.05) return null;
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  return {
    x: (ndcX * 0.5 + 0.5) * screenW,
    y: (0.5 - ndcY * 0.5) * screenH,
    depth: cw,
  };
}

export function screenToWorldRay(invVpMat, screenX, screenY, screenW, screenH) {
  const ndcX = (screenX / screenW) * 2 - 1;
  const ndcY = 1 - (screenY / screenH) * 2;

  const near = transformPoint4(invVpMat, ndcX, ndcY, -1);
  const far = transformPoint4(invVpMat, ndcX, ndcY, 1);

  let dx = far.x - near.x;
  let dy = far.y - near.y;
  let dz = far.z - near.z;
  const len = Math.hypot(dx, dy, dz) || 1;
  return { ox: near.x, oy: near.y, oz: near.z, dx: dx / len, dy: dy / len, dz: dz / len };
}

function transformPoint4(m, x, y, z) {
  const rx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const ry = m[1] * x + m[5] * y + m[9] * z + m[13];
  const rz = m[2] * x + m[6] * y + m[10] * z + m[14];
  const rw = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
  return { x: rx / rw, y: ry / rw, z: rz / rw };
}

export function intersectRayTerrain(ray, heightFn, halfExtent, maxDist = 460) {
  let prevT = 0;
  let prevDiff = ray.oy - heightFn(ray.ox, ray.oz);
  const step = 2.2;
  for (let t = step; t <= maxDist; t += step) {
    const px = ray.ox + ray.dx * t;
    const py = ray.oy + ray.dy * t;
    const pz = ray.oz + ray.dz * t;
    const h = heightFn(px, pz);
    const diff = py - h;
    if (diff <= 0) {
      const frac = prevDiff / (prevDiff - diff + 1e-6);
      const hitT = prevT + (t - prevT) * frac;
      const hx = clamp(ray.ox + ray.dx * hitT, -halfExtent + 4, halfExtent - 4);
      const hz = clamp(ray.oz + ray.dz * hitT, -halfExtent + 4, halfExtent - 4);
      return { x: hx, y: heightFn(hx, hz), z: hz };
    }
    prevT = t;
    prevDiff = diff;
  }
  return null;
}
