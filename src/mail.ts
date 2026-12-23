import type { NoticeLevel, OutgoingNotification } from '@auto-mas/plugin-sdk/server/notifications/service'

/**
 * HTML version of a notice. Mail clients drop scripts, external styles, flex and grid, so the layout is tables with inline
 * styles; the <style> block only adds what a client may ignore: narrow screens and dark mode.
 */

type Scalar = string | number | boolean
type Row = { label: string; value: Scalar }
type Tone = NoticeLevel
type Block =
  | { type: 'text'; text: string }
  | { type: 'heading'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'pairs'; rows: Row[] }
  | { type: 'table'; head: string[]; rows: string[][] }
  | { type: 'results'; rows: { name: string; status: string; detail: string }[] }
  | { type: 'callout'; label: string; text: string }

const levels: Record<NoticeLevel, string> = { info: '通知', success: '成功', warning: '需要留意', error: '失败' }
const colors: Record<Tone, { text: string; soft: string }> = {
  info: { text: '#4d58dd', soft: '#eaebfb' }, success: { text: '#147258', soft: '#e3efeb' },
  warning: { text: '#865720', soft: '#f1ebe4' }, error: { text: '#a5314b', soft: '#f6eaed' },
}
/** Values that report a state, coloured wherever a table shows them. */
const states: Record<string, Tone> = {
  成功: 'success', 完成: 'success', 失败: 'error', 出错: 'error', 未能启动: 'error',
  未做完: 'warning', 未完成: 'warning', 已跳过: 'warning', 需验证: 'warning', 已取消: 'info',
}
const outcomes: Record<string, string> = { incomplete: '未做完', failed: '失败' }

/** Gmail clips a message above about 100 KB, so long tables end with a pointer to the notification center. */
const sectionRows = 30
const totalRows = 120
/** Bytes of the whole mail; log previews take what the rest leaves. */
const mailBytes = 95_000
const previewLineLength = 500

const font = "font-family:'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;"
const table = (inner: string, style = '', className = '') =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"${className ? ` class="${className}"` : ''} style="border-collapse:collapse;${style}">${inner}</table>`

function escape(value: Scalar) {
  return String(value).replace(/[&<>"']/gu, char => `&#${char.charCodeAt(0)};`)
}
const two = (value: number) => String(value).padStart(2, '0')
function localTime(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
}
/** Escaped text; host bodies carry ISO timestamps, shown here in the machine's own time zone. */
function inline(value: Scalar) {
  if (typeof value === 'boolean') return value ? '是' : '否'
  return escape(String(value).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/gu, localTime))
}

/** `text` is the body followed by fields, sections and context. Without that exact ending the whole text is the body. */
function splitBody(message: OutgoingNotification): { body: string; structured: boolean } {
  const { scriptName, accountName, queueName } = message.context
  const names = [scriptName, accountName].filter(Boolean).join(' · ')
  const tail = [
    ...Object.entries(message.fields ?? {}).map(([key, value]) => `${key}：${value}`),
    ...(message.sections ?? []).flatMap(({ title, rows }) => [`【${title}】`, ...rows.map(row => `${row.label}：${row.value}`)]),
    ...names ? [names] : queueName ? [`队列：${queueName}`] : [],
  ].join('\n')
  if (!tail) return { body: message.text, structured: true }
  if (message.text === tail) return { body: '', structured: true }
  return message.text.endsWith(`\n${tail}`) ? { body: message.text.slice(0, -tail.length - 1), structured: true } : { body: message.text, structured: false }
}

const pairLine = /^([^\s：:，。；、|]{1,12})：(.+)$/u
const queueLine = /^(.+?)：(成功|失败|已取消|已跳过|未能启动|未完成)(?:（([^）]+)）)?(?: — (.+))?$/u
const cells = (line: string) => line.trim().replace(/^\||\|$/gu, '').split('|').map(cell => cell.trim())

/** Turns body lines into blocks. The rules are listed in README.md. */
export function parseBody(body: string, kind: string): Block[] {
  const blocks: Block[] = []
  const lines = body.split(/\r?\n/u).map(line => line.trim())
  const queue = kind === 'host:queue.finished'
  let listing = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const last = blocks.at(-1)
    if (!line) continue
    // The header and the count tiles already show these.
    if (kind === 'host:run.finished' && line.startsWith('结束时间：')) continue
    if (queue && line.startsWith('队列：')) continue
    if (queue && line.startsWith('完成情况：')) { listing = true; continue }

    const result = listing ? queueLine.exec(line) : null
    if (result) {
      const row = { name: result[1], status: outcomes[result[3]] ?? result[2], detail: result[4] ?? '' }
      if (last?.type === 'results') last.rows.push(row)
      else blocks.push({ type: 'results', rows: [row] })
      continue
    }
    const heading = /^【(.+)】$/u.exec(line)
    if (heading) { blocks.push({ type: 'heading', text: heading[1] }); continue }
    const error = /^(错误|原因)：(.+)$/u.exec(line)
    if (error) { blocks.push({ type: 'callout', label: error[1], text: error[2] }); continue }
    if (/^\|.+\|$/u.test(line) && /^\|(?:\s*:?-+:?\s*\|)+$/u.test(lines[index + 1] ?? '')) {
      const rows: string[][] = []
      let next = index + 2
      while (/^\|.+\|$/u.test(lines[next] ?? '')) rows.push(cells(lines[next++]))
      blocks.push({ type: 'table', head: cells(line), rows })
      index = next - 1
      continue
    }
    const item = /^[-*•]\s+(.+)$/u.exec(line)
    if (item) {
      if (last?.type === 'list') last.items.push(item[1])
      else blocks.push({ type: 'list', items: [item[1]] })
      continue
    }
    const pair = pairLine.exec(line)
    // One lone「键：值」reads better as a sentence.
    if (pair && (last?.type === 'pairs' && lines[index - 1] || pairLine.test(lines[index + 1] ?? ''))) {
      const row = { label: pair[1], value: pair[2] }
      if (last?.type === 'pairs' && lines[index - 1]) last.rows.push(row)
      else blocks.push({ type: 'pairs', rows: [row] })
      continue
    }
    blocks.push({ type: 'text', text: line })
  }
  return blocks
}

function valueHtml(value: Scalar) {
  const tone = typeof value === 'string' ? states[value] : undefined
  return tone ? `<span class="t-${tone}" style="color:${colors[tone].text};font-weight:600;">${escape(value)}</span>` : inline(value)
}

const line = 'border-top:1px solid #e2e7f0;'
const headingHtml = (text: string) =>
  `<h2 class="text" style="margin:24px 0 8px;font-size:15px;line-height:22px;font-weight:600;color:#17233c;">${escape(text)}</h2>`
const moreHtml = (count: number) => `<p class="muted" style="margin:8px 0 0;font-size:12px;line-height:18px;color:#5e6c84;">其余 ${count} 行请在 AUTO-MASC 通知中心查看</p>`

function rowHtml(row: Row, wide: boolean) {
  return `<tr><td class="line muted${wide ? ' stack' : ''}" valign="top" style="${line}padding:8px 12px 8px 0;color:#5e6c84;${wide ? 'width:30%;' : ''}">${inline(row.label)}</td>`
    + `<td class="line text${wide ? ' stack stack-next' : ''}" valign="top" align="${wide ? 'left' : 'right'}" style="${line}padding:8px 0;color:#17233c;word-break:break-word;">${valueHtml(row.value)}</td></tr>`
}
/** Label and value side by side; long values go under their label on a narrow screen. */
function pairsHtml(rows: Row[]) {
  const wide = rows.some(row => inline(row.value).length > 20)
  return table(rows.map(row => rowHtml(row, wide)).join(''), 'font-size:14px;line-height:22px;')
}
/** Item counts: two columns, one on a narrow screen. */
function countsHtml(rows: Row[]) {
  return `<div style="font-size:0;">${rows.map((row, index) => `<div class="half" style="display:inline-block;width:47%;${index % 2 ? 'margin-left:6%;' : ''}vertical-align:top;">`
    + `${table(rowHtml(row, false), 'font-size:14px;line-height:22px;')}</div>`).join('')}</div>`
}
function tilesHtml(rows: Row[]) {
  const width = Math.floor(100 / rows.length)
  return table(`<tr>${rows.map(({ label, value }) => {
    const tone = value ? states[label] : undefined
    const color = tone === 'error' || tone === 'warning' ? tone : undefined
    return `<td class="soft" width="${width}%" align="center" style="background:#f4f6fb;padding:12px 4px;">`
      + `<div class="${color ? `t-${color}` : 'text'}" style="font-size:22px;line-height:28px;font-weight:600;color:${color ? colors[color].text : '#17233c'};">${escape(value)}</div>`
      + `<div class="muted" style="font-size:12px;line-height:18px;color:#5e6c84;">${escape(label)}</div></td>`
  }).join('')}</tr>`, 'margin:16px 0 0;table-layout:fixed;')
}

function blockHtml(block: Block): string {
  switch (block.type) {
    case 'text': return `<p class="text" style="margin:12px 0 0;font-size:15px;line-height:24px;color:#17233c;word-break:break-word;">${inline(block.text)}</p>`
    case 'heading': return headingHtml(block.text)
    case 'list': return `<ul class="text" style="margin:12px 0 0;padding:0 0 0 20px;font-size:15px;line-height:24px;color:#17233c;">${block.items.map(item => `<li>${inline(item)}</li>`).join('')}</ul>`
    case 'pairs': return `<div style="margin-top:16px;">${pairsHtml(block.rows)}</div>`
    case 'callout': return table(`<tr><td class="b-error" style="background:${colors.error.soft};padding:12px 16px;border-radius:8px;">`
      + `<div class="t-error" style="font-size:13px;line-height:20px;font-weight:600;color:${colors.error.text};">${escape(block.label)}</div>`
      + `<div class="text" style="font-size:14px;line-height:22px;color:#17233c;word-break:break-word;">${inline(block.text)}</div></td></tr>`, 'margin:16px 0 0;border-collapse:separate;')
    case 'table': return table(`<tr>${block.head.map(cell => `<th class="muted" align="left" style="padding:8px 12px 8px 0;font-weight:600;color:#5e6c84;">${inline(cell)}</th>`).join('')}</tr>`
      + block.rows.map(row => `<tr>${block.head.map((_, index) => `<td class="line text" valign="top" style="${line}padding:8px 12px 8px 0;color:#17233c;word-break:break-word;">${valueHtml(row[index] ?? '')}</td>`).join('')}</tr>`).join(''),
    'margin:16px 0 0;font-size:14px;line-height:22px;')
    case 'results': return headingHtml('各账号结果') + table(block.rows.map(row =>
      `<tr><td class="line text" valign="top" style="${line}padding:10px 12px 10px 0;color:#17233c;word-break:break-word;"><div style="font-weight:600;">${inline(row.name)}</div>`
      + `${row.detail ? `<div class="muted" style="font-size:13px;line-height:20px;color:#5e6c84;">${inline(row.detail)}</div>` : ''}</td>`
      + `<td class="line" valign="top" align="right" style="${line}padding:10px 0;white-space:nowrap;">${valueHtml(row.status)}</td></tr>`).join(''), 'font-size:14px;line-height:22px;')
  }
}

function sectionsHtml(message: OutgoingNotification) {
  let left = totalRows
  return (message.sections ?? []).map(({ title, rows }) => {
    const shown = rows.slice(0, Math.min(sectionRows, left))
    left -= shown.length
    const counts = shown.length >= 6 && shown.every(row => typeof row.value === 'number')
    return headingHtml(title) + (counts ? countsHtml(shown) : pairsHtml(shown)) + (rows.length > shown.length ? moreHtml(rows.length - shown.length) : '')
  }).join('')
}

function fieldsHtml(message: OutgoingNotification) {
  const rows = Object.entries(message.fields ?? {}).map(([label, value]) => ({ label, value }))
    // Result fields such as `sanity` are keys for workflows; the summary and sections say the same in words.
    .filter(row => message.kind !== 'host:run.finished' || !/^[a-z]\w*$/iu.test(row.label))
  if (!rows.length) return ''
  if (rows.length <= 5 && rows.every(row => typeof row.value === 'number' && row.label.length <= 4)) return tilesHtml(rows)
  return `<div style="margin-top:16px;">${pairsHtml(rows)}</div>`
}

const style = `
body{margin:0;padding:0}
@media (max-width:480px){
.outer{padding:0!important}.card{border-radius:0!important}.pad{padding-left:20px!important;padding-right:20px!important}
.half{display:block!important;width:100%!important;margin-left:0!important}
.stack{display:block!important;width:auto!important;padding-right:0!important}.stack-next{border-top:0!important;padding-top:0!important}
}
@media (prefers-color-scheme:dark){
.page{background:#121827!important}.card{background:#1b2436!important}.soft{background:#232d42!important}
.text{color:#ebf0fc!important}.muted{color:#a6b4cc!important}.line{border-color:#35415a!important}
.t-info{color:#a2aaff!important}.t-success{color:#7ad6b0!important}.t-warning{color:#f2bc73!important}.t-error{color:#ff9caf!important}
.b-info{background:#2b3450!important}.b-success{background:#24403f!important}.b-warning{background:#3b3a3c!important}.b-error{background:#3d3042!important}
}`

const errorLine = /\b(?:ERROR|ERR|FATAL|CRITICAL|Traceback|\w*(?:Error|Exception))\b|错误|失败|异常/u
const warningLine = /\b(?:WARN|WARNING)\b|警告/u

/** The end of a text file, newest lines last, in at most `limit` lines and `budget` bytes of HTML. Always dark, like a console. */
function logHtml(file: { name: string; text: string }, limit: number, budget: number): string {
  // Colour codes and other control characters would show as noise.
  const lines = file.text.replace(/\u001b\[[\d;?]*[A-Za-z]/gu, '').replace(/\r\n?/gu, '\n').replace(/[\0-\u0008\u000b-\u001f\u007f]/gu, '').trimEnd().split('\n')
  if (lines.length === 1 && !lines[0]) return ''
  const shown: string[] = []
  let left = budget - 1200
  for (const line of lines.slice(-limit).reverse()) {
    const text = escape(line.length > previewLineLength ? `${line.slice(0, previewLineLength)}…` : line)
    const html = errorLine.test(line) ? `<span style="color:#ff9caf;">${text}</span>` : warningLine.test(line) ? `<span style="color:#f2bc73;">${text}</span>` : text
    left -= Buffer.byteLength(html) + 1
    if (left < 0) break
    shown.unshift(html)
  }
  if (!shown.length) return ''
  const count = shown.length < lines.length ? `最后 ${shown.length} 行，共 ${lines.length} 行` : `${lines.length} 行`
  // Clients without <details> show it open, so the box also scrolls instead of stretching the mail.
  return `<details style="margin:20px 0 0;"><summary class="text" style="cursor:pointer;font-size:14px;line-height:22px;font-weight:600;color:#17233c;">${escape(file.name)} <span class="muted" style="font-weight:400;color:#5e6c84;">${count}</span></summary>
<div style="margin-top:8px;max-height:360px;overflow:auto;background:#121827;border-radius:8px;"><pre style="margin:0;padding:12px 14px;font-family:Consolas,'Cascadia Mono',Menlo,'Microsoft YaHei',monospace;font-size:12px;line-height:19px;color:#d5deef;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;">${shown.join('\n')}</pre></div></details>`
}

export type MailOptions = {
  /** The files go out with the mail. Otherwise images are left out of the body too. */
  attached: boolean
  /** Lines shown of each text file, 0 for no preview. */
  logLines: number
  /** The address of the image at an index of `message.images`: `cid:` in a mail, a data URL in a preview. */
  imageSrc(index: number): string
}

export function mailHtml(message: OutgoingNotification, { attached, logLines, imageSrc }: MailOptions): string {
  const { body, structured } = splitBody(message)
  const blocks = parseBody(body, message.kind)
  const color = colors[message.level]
  const { scriptName, accountName, queueName } = message.context
  // A queue's own notices already name it in the title.
  const origin = [queueName, scriptName, accountName].filter(name => name && !(name === queueName && message.title.includes(name))).join(' · ')
  const sent = attached ? [...message.images, ...message.texts].map(file => file.name) : []
  const missing = message.attachments.filter(item => !sent.includes(item.name))
  // Counts lead a queue summary; elsewhere the body introduces the figures.
  const fields = structured ? fieldsHtml(message) : ''
  const content = blocks.map(blockHtml).join('')
  const images = !attached ? '' : message.images.map((image, index) =>
    `<img src="${escape(imageSrc(index))}" alt="${escape(image.name)}" width="536" style="display:block;width:100%;max-width:100%;height:auto;margin:16px 0 0;border:0;border-radius:8px;">`).join('')
  const preview = body.split('\n').filter(Boolean).slice(0, 3).map(inline).join(' ')

  const page = (previews: string) => `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escape(message.title)}</title><style>${style}</style></head>
<body class="page" style="margin:0;padding:0;background:#f4f6fb;">
<div style="display:none;max-height:0;overflow:hidden;">${preview}</div>
${table(`<tr><td class="outer" align="center" style="padding:24px 12px;">
${table(`<tr><td class="pad" style="padding:28px 32px 32px;">
${table(`<tr><td class="muted" style="font-size:13px;line-height:20px;color:#5e6c84;">AUTO-MASC</td><td class="muted" align="right" style="font-size:13px;line-height:20px;color:#5e6c84;">${escape(localTime(message.time))}</td></tr>`)}
<div style="margin-top:20px;"><span class="t-${message.level} b-${message.level}" style="display:inline-block;padding:2px 10px;border-radius:6px;background:${color.soft};font-size:13px;line-height:20px;font-weight:600;color:${color.text};">${levels[message.level]}</span></div>
<h1 class="text" style="margin:10px 0 0;font-size:22px;line-height:30px;font-weight:600;color:#17233c;word-break:break-word;">${escape(message.title)}</h1>
${origin ? `<div class="muted" style="margin-top:4px;font-size:14px;line-height:22px;color:#5e6c84;">${escape(origin)}</div>` : ''}
${message.kind === 'host:queue.finished' ? fields + content : content + fields}${structured ? sectionsHtml(message) : ''}${images}${previews}
${missing.length ? `<p class="muted" style="margin:20px 0 0;font-size:13px;line-height:20px;color:#5e6c84;">${missing.map(item => escape(item.name)).join('、')} 未作为附件发送，可在 AUTO-MASC 通知中心下载。</p>` : ''}
</td></tr>`, `max-width:600px;margin:0 auto;background:#ffffff;border-collapse:separate;border-radius:12px;text-align:left;${font}`, 'card')}
</td></tr>`, 'background:#f4f6fb;', 'page')}
</body></html>`
  if (!logLines || !message.texts.length) return page('')
  let budget = mailBytes - Buffer.byteLength(page(''))
  let previews = ''
  for (const [index, file] of message.texts.entries()) {
    const html = logHtml(file, logLines, Math.floor(budget / (message.texts.length - index)))
    budget -= Buffer.byteLength(html)
    previews += html
  }
  return page(previews)
}
