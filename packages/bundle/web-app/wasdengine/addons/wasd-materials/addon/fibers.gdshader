// SPDX-License-Identifier: CC0-1.0
// The strip runs from the root to the tip along decreasing UV.y.
shader_type spatial;
#include "res://addons/wasd_materials/tangents.gdshaderinc"
render_mode cull_disabled;

// How far the hair sways from its rest, in meters. WasdCharacter3D sets it, and UV2.x is each point's share of it.
uniform vec3 sway = vec3(0.0);

varying vec3 axis;
varying float exposure;
varying float cuticle;

void vertex() {
	VERTEX += sway * UV2.x;
}

void fragment() {
	wasd_tangents(VERTEX, UV, NORMAL, TANGENT, BINORMAL);
	vec3 n = dot(NORMAL, VIEW) < 0.0 ? -NORMAL : NORMAL;
	axis = dot(BINORMAL, BINORMAL) > 0.0001 ? -normalize(BINORMAL) : vec3(0., 1., 0.);
	// Smooth the cylindrical profile towards its mean below pixel width.
	// A covered sample can lie outside the triangle at the pixel center.
	float x = clamp(UV.x * 2. - 1., -1., 1.);
	float resolved = 1. - smoothstep(.35, 2., fwidth(UV.x));
	vec3 dye = clamp(COLOR.rgb, vec3(0.), vec3(1.));
	exposure = .32 + .68 * smoothstep(0., .39, 1. - UV.y);
	cuticle = .066 + .029 * sqrt(dye.r);
	ALBEDO = dye * (.60 + .40 * exposure) * mix(.91, 1. - .25 * x * x, resolved);
	if (OUTPUT_IS_SRGB) {
		// A mesh's colors are linear. The Compatibility renderer, which Web builds use, reads ALBEDO as sRGB.
		ALBEDO = mix(1.055 * pow(ALBEDO, vec3(1. / 2.4)) - .055, 12.92 * ALBEDO, lessThan(ALBEDO, vec3(.0031308)));
	}
	NORMAL = normalize(n + TANGENT * x * .38 * resolved);
	ROUGHNESS = .49;
	SPECULAR = .25;
}

void light() {
	// Light incident along the fiber illuminates less of the cylinder.
	float incidence = clamp(dot(axis, LIGHT), -1., 1.);
	float transverse = sqrt(max(0., 1. - incidence * incidence));
	float facing = clamp(.48 + .52 * dot(NORMAL, LIGHT), 0., 1.);
	float backlight = max(0., dot(-LIGHT, VIEW));
	vec3 energy = ATTENUATION * LIGHT_COLOR;
	float diffuse = (.21 + .65 * facing) * (.38 + .62 * transverse);
	DIFFUSE_LIGHT += energy * (diffuse * (.62 + .38 * exposure)) / PI;

	// Shift the surface reflection and the colored internal reflection in
	// opposite directions along the strand. Use the sum of the sines of
	// the elevation angles, which remains finite even at grazing incidence.
	float outgoing = dot(axis, VIEW);
	float h = .5 * (incidence + outgoing);
	float r = h + cuticle;
	float trt = h - 1.55 * cuticle;
	float surface = exp(-76. * r * r);
	float internal = exp(-22. * trt * trt);
	float grazing = 1. - clamp(dot(NORMAL, VIEW), 0., 1.);
	vec3 tint = sqrt(ALBEDO);
	vec3 reflection = vec3(.032 + .015 * grazing * grazing) * surface;
	reflection += tint * .047 * internal;
	// Transmission is strongest through thin locks at the silhouette.
	vec3 transmission = (.006 + .108 * tint) * pow(backlight, 4.) * transverse;
	SPECULAR_LIGHT += energy * exposure * ((.23 + .77 * facing) * reflection + transmission);
}
