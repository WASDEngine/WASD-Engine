/**
 * Draws the views that the main process dispatches as `launch-update` events. The page has no channel to the main
 * process and no controls, because the user cannot put the update off.
 */
(() => {
  const bar = document.getElementById('bar')
  const detail = document.getElementById('detail')
  document.addEventListener('launch-update', (event) => {
    const view = event.detail
    document.documentElement.lang = view.locale
    document.title = view.title
    document.getElementById('status').textContent = view.status
    detail.textContent = view.detail ?? ''
    // Without the detail, the status and the bar stay centered in the window.
    detail.hidden = view.detail === undefined
    bar.setAttribute('aria-label', view.progressLabel)
    const percent = document.getElementById('percent')
    const fill = document.getElementById('fill')
    if (view.percent === undefined) {
      fill.style.width = ''
      bar.classList.add('indeterminate')
      bar.removeAttribute('aria-valuenow')
      bar.removeAttribute('aria-valuetext')
      percent.textContent = ''
    } else {
      const text = new Intl.NumberFormat(view.locale, { style: 'percent', maximumFractionDigits: 0 }).format(view.percent / 100)
      bar.classList.remove('indeterminate')
      bar.setAttribute('aria-valuenow', String(Math.round(view.percent)))
      bar.setAttribute('aria-valuetext', text)
      fill.style.width = `${String(view.percent)}%`
      percent.textContent = text
    }
    document.getElementById('content').hidden = false
  })
})()
