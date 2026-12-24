// SPDX-License-Identifier: CC0-1.0
// Which way a surface's picture runs, on every renderer. In the Compatibility renderer of Godot 4.8, which every Web
// build uses, a mesh that a skeleton moves has the same TANGENT at all of its points, and no BINORMAL at some of them
// where the weights of its blend shapes add up to 1. How place and UV change from pixel to pixel tells both.

// Puts right TANGENT, along which UV.x grows and UV.y stays, and BINORMAL, square to it, which points to where UV.y
// falls. Both are zero where the UVs cover no area.
void wasd_tangents(vec3 vertex, vec2 uv, vec3 normal, inout vec3 tangent, inout vec3 binormal) {
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
	vec3 px = dFdx(vertex);
	vec3 py = dFdy(vertex);
	vec2 ux = dFdx(uv);
	vec2 uy = dFdy(uv);
	float turn = sign(ux.x * uy.y - uy.x * ux.y);
	vec3 along = (px * uy.y - py * ux.y) * turn;
	along -= normal * dot(normal, along);
	tangent = along * inversesqrt(max(dot(along, along), 1e-24));
	binormal = cross(normal, tangent);
	binormal *= dot(binormal, py * ux.x - px * uy.x) * turn > 0.0 ? -1.0 : 1.0;
#endif
}
