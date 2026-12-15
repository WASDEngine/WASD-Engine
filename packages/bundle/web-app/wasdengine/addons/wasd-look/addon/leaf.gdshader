// SPDX-License-Identifier: CC0-1.0
shader_type spatial;
render_mode cull_disabled;
uniform sampler2D tips : source_color, filter_linear_mipmap, repeat_disable;
uniform bool cutout = false;
uniform bool distant = false;
uniform float wind = 0.035;
void vertex() {
	vec3 p = (MODEL_MATRIX * vec4(VERTEX,1.0)).xyz;
	float wave = sin(p.z * 1.7 + p.x + TIME * 1.42) + sin(p.x*3.7 - TIME*2.2)*0.37;
	VERTEX.xz += vec2(0.86,0.42)*wave*wind*COLOR.a;
	if (distant) {
		float variation = fract(dot(MODEL_MATRIX[3].xz,vec2(0.137,0.371)));
		COLOR.rgb *= mix(vec3(0.54,0.65,0.69),vec3(1.19,1.24,0.91),variation);
		UV.y += step(0.5,variation)*0.5;
	}
}
void fragment() {
	vec3 leaf = COLOR.rgb;
	if (cutout) {
		vec4 sprig = texture(tips, UV);
		if (sprig.a < (distant ? 0.33 : 0.39)) { discard; }
		leaf *= mix(vec3(0.38),sprig.rgb,0.8) + 0.16;
	} else {
		leaf *= 0.92 + 0.24*smoothstep(0.0,0.19,abs(UV.x-0.5));
	}
	ALBEDO = leaf;
	ROUGHNESS = 0.78;
	SPECULAR = 0.19;
	EMISSION = leaf * (distant ? 0.27 : 0.085);
	BACKLIGHT = leaf * vec3(0.66,0.68,0.37);
}
