/** Copy of the composer's pick button, its quotes, and its notices in every shipped language. */

/** Locale namespace of the copy. */
export const NS = 'urjarvis.design-mode'

/** Simplified Chinese copy. */
export const zh = {
  'button.pick': '从边栏浏览器选取元素',
  'button.stop': '停止选取（Esc）',
  'quote.label': '网页元素',
  'notice.noPage': '先在右侧边栏的浏览器里打开要改的网页，再选取元素',
  'notice.startFailed': '无法在这个网页上选取：{reason}',
  'notice.failed': '无法读取这个元素：{reason}',
  'notice.unreadable': '这个网页返回的元素信息无法读取',
  'notice.notAdded': '输入框现在不能添加元素',
}

/** A key of the copy. */
export type DesignModeKey = keyof typeof zh

/** English copy. */
export const en: Record<DesignModeKey, string> = {
  'button.pick': 'Pick an element from the sidebar browser',
  'button.stop': 'Stop picking (Esc)',
  'quote.label': 'Page element',
  'notice.noPage': 'Open the page in the right sidebar browser, then pick an element',
  'notice.startFailed': 'Can\'t pick on this page: {reason}',
  'notice.failed': 'Can\'t read this element: {reason}',
  'notice.unreadable': 'This page returned element details that can\'t be read',
  'notice.notAdded': 'The composer can\'t take an element right now',
}

/** Japanese copy. */
export const ja: Record<DesignModeKey, string> = {
  'button.pick': 'サイドバーのブラウザーから要素を選択',
  'button.stop': '選択を停止（Esc）',
  'quote.label': 'ページ要素',
  'notice.noPage': '右サイドバーのブラウザーでページを開いてから要素を選択してください',
  'notice.startFailed': 'このページでは選択できません：{reason}',
  'notice.failed': 'この要素を読み取れません：{reason}',
  'notice.unreadable': 'このページが返した要素の情報を読み取れません',
  'notice.notAdded': '入力欄に要素を追加できません',
}

/** Spanish copy. */
export const es: Record<DesignModeKey, string> = {
  'button.pick': 'Elegir un elemento del navegador lateral',
  'button.stop': 'Dejar de elegir (Esc)',
  'quote.label': 'Elemento de la página',
  'notice.noPage': 'Abre la página en el navegador de la barra lateral derecha y elige un elemento',
  'notice.startFailed': 'No se puede elegir en esta página: {reason}',
  'notice.failed': 'No se puede leer este elemento: {reason}',
  'notice.unreadable': 'Esta página devolvió datos del elemento que no se pueden leer',
  'notice.notAdded': 'El cuadro de mensaje no puede añadir el elemento ahora',
}

/** French copy. */
export const fr: Record<DesignModeKey, string> = {
  'button.pick': 'Choisir un élément dans le navigateur latéral',
  'button.stop': 'Arrêter la sélection (Échap)',
  'quote.label': 'Élément de la page',
  'notice.noPage': 'Ouvrez la page dans le navigateur de la barre latérale droite, puis choisissez un élément',
  'notice.startFailed': 'Impossible de choisir sur cette page : {reason}',
  'notice.failed': 'Impossible de lire cet élément : {reason}',
  'notice.unreadable': 'Cette page a renvoyé des détails d\'élément illisibles',
  'notice.notAdded': 'La zone de saisie ne peut pas ajouter l\'élément pour le moment',
}

/** German copy. */
export const de: Record<DesignModeKey, string> = {
  'button.pick': 'Element im Seitenleisten-Browser auswählen',
  'button.stop': 'Auswahl beenden (Esc)',
  'quote.label': 'Seitenelement',
  'notice.noPage': 'Öffne die Seite im Browser der rechten Seitenleiste und wähle dann ein Element aus',
  'notice.startFailed': 'Auf dieser Seite ist keine Auswahl möglich: {reason}',
  'notice.failed': 'Dieses Element kann nicht gelesen werden: {reason}',
  'notice.unreadable': 'Diese Seite hat unlesbare Elementangaben geliefert',
  'notice.notAdded': 'Das Eingabefeld kann das Element gerade nicht aufnehmen',
}

/** Russian copy. */
export const ru: Record<DesignModeKey, string> = {
  'button.pick': 'Выбрать элемент в боковом браузере',
  'button.stop': 'Остановить выбор (Esc)',
  'quote.label': 'Элемент страницы',
  'notice.noPage': 'Откройте страницу в браузере правой боковой панели, затем выберите элемент',
  'notice.startFailed': 'На этой странице нельзя выбрать элемент: {reason}',
  'notice.failed': 'Не удалось прочитать этот элемент: {reason}',
  'notice.unreadable': 'Страница вернула данные элемента, которые нельзя прочитать',
  'notice.notAdded': 'Поле ввода сейчас не может добавить элемент',
}

/** Portuguese copy. */
export const pt: Record<DesignModeKey, string> = {
  'button.pick': 'Escolher um elemento do navegador lateral',
  'button.stop': 'Parar de escolher (Esc)',
  'quote.label': 'Elemento da página',
  'notice.noPage': 'Abra a página no navegador da barra lateral direita e escolha um elemento',
  'notice.startFailed': 'Não é possível escolher nesta página: {reason}',
  'notice.failed': 'Não é possível ler este elemento: {reason}',
  'notice.unreadable': 'Esta página devolveu dados do elemento que não podem ser lidos',
  'notice.notAdded': 'A caixa de mensagem não pode adicionar o elemento agora',
}
