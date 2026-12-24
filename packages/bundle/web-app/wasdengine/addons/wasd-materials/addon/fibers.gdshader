// SPDX-License-Identifier: CC0-1.0
// One tapered strip per combed curve. Its longitudinal UV follows the tangent.
shader_type spatial;
render_mode cull_disabled;
varying vec3 axis;
varying float depth_tint;

void fragment() {
	vec3 n = FRONT_FACING ? NORMAL : -NORMAL;
	axis = length(BINORMAL) > 0.01 ? normalize(BINORMAL) : vec3(0., 1., 0.);
	// Thin strands can intersect a multisample pixel whose center is outside the triangle.
	float cross_section = clamp(UV.x * 2. - 1., -1., 1.);
	depth_tint = 0.47 + 0.53 * smoothstep(0., 0.34, 1. - UV.y);
	ALBEDO = clamp(COLOR.rgb, vec3(0.), vec3(1.)) * (0.89 - 0.14 * cross_section * cross_section) * depth_tint;
	NORMAL = normalize(n + TANGENT * cross_section * 0.17);
	ROUGHNESS = 0.56;
	SPECULAR = 0.18;
}

void light() {
	// A cylindrical fiber scatters around its tangent. Wrap the diffuse
	// light so adjoining strips stay continuous when a lock turns.
	float facing = clamp(0.52 * dot(NORMAL, LIGHT) + 0.48, 0., 1.);
	float along = dot(axis, LIGHT);
	float scatter = sqrt(max(1. - along * along, 0.));
	float through = pow(max(dot(-LIGHT, VIEW), 0.), 4.);
	vec3 radiance = ATTENUATION * LIGHT_COLOR;
	DIFFUSE_LIGHT += (0.18 + 0.63 * facing + 0.19 * through) * scatter * radiance / PI;
	// Shift the cuticle reflection and the broader, pigmented reflection
	// in opposite directions. Attenuate both where fibers meet the skin.
	vec3 half_way = normalize(LIGHT + VIEW);
	float h = dot(axis, half_way);
	float tilt = 0.10 * max(0., dot(NORMAL, half_way));
	float primary = exp(-39. * (h - tilt) * (h - tilt));
	float secondary = exp(-13. * (h + 1.8 * tilt) * (h + 1.8 * tilt));
	vec3 sheen = vec3(0.017) * primary + (vec3(0.0035) + ALBEDO * 0.14) * secondary;
	SPECULAR_LIGHT += sheen * radiance * facing * depth_tint;
}
