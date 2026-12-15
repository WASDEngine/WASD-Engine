// SPDX-License-Identifier: CC0-1.0
shader_type spatial;
render_mode cull_disabled;
uniform sampler2D tips : source_color, filter_linear_mipmap, repeat_disable;
uniform bool cutout = false;
uniform float wind = 0.035;
void vertex() {
	vec3 p = (MODEL_MATRIX * vec4(VERTEX,1.0)).xyz;
	float wave = sin(p.z * 1.7 + p.x + TIME * 1.42) + sin(p.x*3.7 - TIME*2.2)*0.37;
	VERTEX.xz += vec2(0.86,0.42)*wave*wind*COLOR.a;
}
void fragment() {
	vec4 sprig = cutout ? texture(tips, UV) : vec4(1.0);
	if (cutout) {
		float edge = abs(UV.x * 2.0 - 1.0) + pow(1.0-UV.y, 1.74) * 0.79;
		if (sprig.a < 0.34 + smoothstep(0.65,1.02,edge) * 0.66 || UV.y > 0.99 - 0.53*abs(UV.x-0.5)) { discard; }
	}
	vec3 leaf = COLOR.rgb * mix(vec3(1.0),sprig.rgb,0.52);
	ALBEDO = leaf;
	ROUGHNESS = 0.78;
	SPECULAR = 0.19;
	EMISSION = leaf * 0.075;
	BACKLIGHT = leaf * vec3(0.58,0.61,0.31);
}
