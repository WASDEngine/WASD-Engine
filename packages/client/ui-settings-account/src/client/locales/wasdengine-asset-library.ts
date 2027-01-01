/**
 * WASD Engine's copy for the Asset Library (fork-owned; `wasdengine/FORK.md` lists the fork changes), which upstream's
 * `settings.account` dictionaries do not have: the page of the introduction and the dialog with the same content, whose
 * toggle offers a discount on AI usage for contributing, and the switch in Settings › Account. `{discount}` is the
 * formatted percent that contributing takes off; while it takes nothing off, `assetLibraryContribute` stands in for
 * `assetLibraryOffer`, and in Settings `assetLibrarySettingTerms` for `assetLibrarySettingOffer`. The terms say what
 * contributing shares and with whom, and in Settings, where it is turned off, that what was shared stays shared.
 */

/** English messages; every language has the same keys. */
const en = {
  assetLibraryTitle: 'Asset Library',
  assetLibraryIntroduction: 'A shared library of game assets, made by the people who use WASD Engine.',
  assetLibraryOffer: 'Contribute to Asset Library and get {discount} off your WASD Engine usage.',
  assetLibraryContribute: 'Contribute to Asset Library',
  assetLibraryTerms: 'While this is on, the 3D models, animations, images, music, and sound effects you generate go into the library with their prompts, for other WASD Engine users to use. You can turn this off in Settings at any time.',
  assetLibrarySettingOffer: 'While this is on, you get {discount} off your WASD Engine usage, and the 3D models, animations, images, music, and sound effects you generate go into the library with their prompts, for other WASD Engine users to use. They stay there after you turn this off.',
  assetLibrarySettingTerms: 'While this is on, the 3D models, animations, images, music, and sound effects you generate go into the library with their prompts, for other WASD Engine users to use. They stay there after you turn this off.',
  assetLibraryError: 'Your choice could not be saved. Try again.',
  assetLibraryLater: 'Not now',
} as const

/** Keys of the Asset Library's messages. */
export type WasdengineAssetLibraryKey = keyof typeof en
type Messages = Readonly<Record<WasdengineAssetLibraryKey, string>>

/** The Asset Library's messages, by language; English covers a language without its own. */
export const WASDENGINE_ASSET_LIBRARY_MESSAGES: { readonly en: Messages; readonly [language: string]: Messages | undefined } = {
  en,
  zh: {
    assetLibraryTitle: '素材库',
    assetLibraryIntroduction: '由 WASD Engine 用户共同打造的游戏素材共享库。',
    assetLibraryOffer: '为素材库贡献作品，WASD Engine 用量立减 {discount}。',
    assetLibraryContribute: '为素材库贡献作品',
    assetLibraryTerms: '开启后，你生成的 3D 模型、动画、图片、音乐和音效会连同提示词一起进入素材库，供其他 WASD Engine 用户使用。你可以随时在设置中关闭。',
    assetLibrarySettingOffer: '开启期间，你的 WASD Engine 用量立减 {discount}，你生成的 3D 模型、动画、图片、音乐和音效会连同提示词一起进入素材库，供其他 WASD Engine 用户使用。关闭后，这些内容仍会保留在库中。',
    assetLibrarySettingTerms: '开启期间，你生成的 3D 模型、动画、图片、音乐和音效会连同提示词一起进入素材库，供其他 WASD Engine 用户使用。关闭后，这些内容仍会保留在库中。',
    assetLibraryError: '未能保存你的选择，请重试。',
    assetLibraryLater: '暂不需要',
  },
  ja: {
    assetLibraryTitle: 'アセットライブラリ',
    assetLibraryIntroduction: 'WASD Engine のユーザーみんなで作る、ゲームアセットの共有ライブラリです。',
    assetLibraryOffer: 'アセットライブラリに提供すると、WASD Engine の使用量が {discount} 割引になります。',
    assetLibraryContribute: 'アセットライブラリに提供する',
    assetLibraryTerms: 'オンの間に生成した 3D モデル、アニメーション、画像、音楽、効果音は、プロンプトとともにライブラリに追加され、ほかの WASD Engine ユーザーが利用できます。設定でいつでもオフにできます。',
    assetLibrarySettingOffer: 'オンの間は WASD Engine の使用量が {discount} 割引になり、生成した 3D モデル、アニメーション、画像、音楽、効果音はプロンプトとともにライブラリに追加され、ほかの WASD Engine ユーザーが利用できます。オフにした後も、追加されたものはライブラリに残ります。',
    assetLibrarySettingTerms: 'オンの間に生成した 3D モデル、アニメーション、画像、音楽、効果音は、プロンプトとともにライブラリに追加され、ほかの WASD Engine ユーザーが利用できます。オフにした後も、追加されたものはライブラリに残ります。',
    assetLibraryError: '選択を保存できませんでした。もう一度お試しください。',
    assetLibraryLater: '今はしない',
  },
  es: {
    assetLibraryTitle: 'Biblioteca de recursos',
    assetLibraryIntroduction: 'Una biblioteca compartida de recursos para juegos, creada por quienes usan WASD Engine.',
    assetLibraryOffer: 'Contribuye a la Biblioteca de recursos y obtén un {discount} de descuento en tu uso de WASD Engine.',
    assetLibraryContribute: 'Contribuir a la Biblioteca de recursos',
    assetLibraryTerms: 'Mientras esta opción esté activada, los modelos 3D, las animaciones, las imágenes, la música y los efectos de sonido que generes se añaden a la biblioteca con sus prompts, para que otros usuarios de WASD Engine los usen. Puedes desactivarla en Configuración cuando quieras.',
    assetLibrarySettingOffer: 'Mientras esta opción esté activada, obtienes un {discount} de descuento en tu uso de WASD Engine, y los modelos 3D, las animaciones, las imágenes, la música y los efectos de sonido que generes se añaden a la biblioteca con sus prompts, para que otros usuarios de WASD Engine los usen. Seguirán en la biblioteca aunque desactives la opción.',
    assetLibrarySettingTerms: 'Mientras esta opción esté activada, los modelos 3D, las animaciones, las imágenes, la música y los efectos de sonido que generes se añaden a la biblioteca con sus prompts, para que otros usuarios de WASD Engine los usen. Seguirán en la biblioteca aunque desactives la opción.',
    assetLibraryError: 'No se pudo guardar tu elección. Inténtalo de nuevo.',
    assetLibraryLater: 'Ahora no',
  },
  fr: {
    assetLibraryTitle: 'Bibliothèque de ressources',
    assetLibraryIntroduction: 'Une bibliothèque partagée de ressources de jeu, créée par les personnes qui utilisent WASD Engine.',
    assetLibraryOffer: 'Contribuez à la Bibliothèque de ressources et obtenez {discount} de réduction sur votre utilisation de WASD Engine.',
    assetLibraryContribute: 'Contribuer à la Bibliothèque de ressources',
    assetLibraryTerms: "Tant que cette option est activée, les modèles 3D, les animations, les images, la musique et les effets sonores que vous générez rejoignent la bibliothèque avec leurs prompts, pour que d'autres utilisateurs de WASD Engine puissent s'en servir. Vous pouvez la désactiver à tout moment dans Paramètres.",
    assetLibrarySettingOffer: "Tant que cette option est activée, vous bénéficiez de {discount} de réduction sur votre utilisation de WASD Engine, et les modèles 3D, les animations, les images, la musique et les effets sonores que vous générez rejoignent la bibliothèque avec leurs prompts, pour que d'autres utilisateurs de WASD Engine puissent s'en servir. Ils y restent une fois l'option désactivée.",
    assetLibrarySettingTerms: "Tant que cette option est activée, les modèles 3D, les animations, les images, la musique et les effets sonores que vous générez rejoignent la bibliothèque avec leurs prompts, pour que d'autres utilisateurs de WASD Engine puissent s'en servir. Ils y restent une fois l'option désactivée.",
    assetLibraryError: "Votre choix n'a pas pu être enregistré. Réessayez.",
    assetLibraryLater: 'Pas maintenant',
  },
  de: {
    assetLibraryTitle: 'Asset-Bibliothek',
    assetLibraryIntroduction: 'Eine gemeinsame Bibliothek mit Spiel-Assets von den Menschen, die WASD Engine nutzen.',
    assetLibraryOffer: 'Tragen Sie zur Asset-Bibliothek bei und erhalten Sie {discount} Rabatt auf Ihre Nutzung von WASD Engine.',
    assetLibraryContribute: 'Zur Asset-Bibliothek beitragen',
    assetLibraryTerms: 'Solange dies aktiviert ist, kommen die 3D-Modelle, Animationen, Bilder, Musikstücke und Soundeffekte, die Sie generieren, mit ihren Prompts in die Bibliothek, wo andere sie in WASD Engine verwenden können. Sie können dies jederzeit in den Einstellungen deaktivieren.',
    assetLibrarySettingOffer: 'Solange dies aktiviert ist, erhalten Sie {discount} Rabatt auf Ihre Nutzung von WASD Engine, und die 3D-Modelle, Animationen, Bilder, Musikstücke und Soundeffekte, die Sie generieren, kommen mit ihren Prompts in die Bibliothek, wo andere sie in WASD Engine verwenden können. Sie bleiben dort, auch nachdem Sie dies deaktiviert haben.',
    assetLibrarySettingTerms: 'Solange dies aktiviert ist, kommen die 3D-Modelle, Animationen, Bilder, Musikstücke und Soundeffekte, die Sie generieren, mit ihren Prompts in die Bibliothek, wo andere sie in WASD Engine verwenden können. Sie bleiben dort, auch nachdem Sie dies deaktiviert haben.',
    assetLibraryError: 'Ihre Auswahl konnte nicht gespeichert werden. Versuchen Sie es erneut.',
    assetLibraryLater: 'Nicht jetzt',
  },
  ru: {
    assetLibraryTitle: 'Библиотека ассетов',
    assetLibraryIntroduction: 'Общая библиотека игровых ассетов, которую создают пользователи WASD Engine.',
    assetLibraryOffer: 'Пополняйте Библиотеку ассетов и получайте скидку {discount} на использование WASD Engine.',
    assetLibraryContribute: 'Пополнять Библиотеку ассетов',
    assetLibraryTerms: 'Пока этот параметр включён, 3D-модели, анимации, изображения, музыка и звуковые эффекты, которые вы генерируете, попадают в библиотеку вместе с промптами, и другие пользователи WASD Engine могут их использовать. Параметр можно отключить в любой момент в настройках.',
    assetLibrarySettingOffer: 'Пока этот параметр включён, вы получаете скидку {discount} на использование WASD Engine, а 3D-модели, анимации, изображения, музыка и звуковые эффекты, которые вы генерируете, попадают в библиотеку вместе с промптами, и другие пользователи WASD Engine могут их использовать. Они останутся там и после его отключения.',
    assetLibrarySettingTerms: 'Пока этот параметр включён, 3D-модели, анимации, изображения, музыка и звуковые эффекты, которые вы генерируете, попадают в библиотеку вместе с промптами, и другие пользователи WASD Engine могут их использовать. Они останутся там и после его отключения.',
    assetLibraryError: 'Не удалось сохранить ваш выбор. Попробуйте ещё раз.',
    assetLibraryLater: 'Не сейчас',
  },
  pt: {
    assetLibraryTitle: 'Biblioteca de recursos',
    assetLibraryIntroduction: 'Uma biblioteca compartilhada de recursos para jogos, criada por quem usa o WASD Engine.',
    assetLibraryOffer: 'Contribua com a Biblioteca de recursos e ganhe {discount} de desconto no seu uso do WASD Engine.',
    assetLibraryContribute: 'Contribuir com a Biblioteca de recursos',
    assetLibraryTerms: 'Enquanto esta opção estiver ativada, os modelos 3D, as animações, as imagens, as músicas e os efeitos sonoros que você gerar vão para a biblioteca com seus prompts, para que outros usuários do WASD Engine possam usá-los. Você pode desativá-la a qualquer momento em Configurações.',
    assetLibrarySettingOffer: 'Enquanto esta opção estiver ativada, você ganha {discount} de desconto no seu uso do WASD Engine, e os modelos 3D, as animações, as imagens, as músicas e os efeitos sonoros que você gerar vão para a biblioteca com seus prompts, para que outros usuários do WASD Engine possam usá-los. Eles continuam lá depois que você desativar a opção.',
    assetLibrarySettingTerms: 'Enquanto esta opção estiver ativada, os modelos 3D, as animações, as imagens, as músicas e os efeitos sonoros que você gerar vão para a biblioteca com seus prompts, para que outros usuários do WASD Engine possam usá-los. Eles continuam lá depois que você desativar a opção.',
    assetLibraryError: 'Não foi possível salvar sua escolha. Tente novamente.',
    assetLibraryLater: 'Agora não',
  },
}
