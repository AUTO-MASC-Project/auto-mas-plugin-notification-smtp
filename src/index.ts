import nodemailer from 'nodemailer'
import { Schema } from '@auto-mas/plugin-sdk/server/schema'
import { channelFeature } from '@auto-mas/plugin-sdk/server/notifications/channel'
import { NotificationError } from '@auto-mas/plugin-sdk/server/notifications/service'
import { mailHtml } from './mail.ts'

const Config = Schema.object({
  host: Schema.string().required().description('SMTP 服务器'),
  port: Schema.natural().min(1).max(65535).default(465).description('SMTP 端口'),
  security: Schema.union(['tls', 'starttls']).default('tls').description('传输加密方式'),
  username: Schema.string().default('').description('SMTP 用户名'),
  password: Schema.string().role('secret').default('').description('SMTP 密码或授权码'),
  fromName: Schema.string().default('AUTO-MASC').description('发件人名称，显示在收件箱和邮件通知里；留空则由邮件客户端显示邮箱账号'),
  from: Schema.string().required().description('发件人邮箱'),
  to: Schema.array(Schema.string().min(1).required()).min(1).required().description('收件人邮箱'),
  attachments: Schema.boolean().default(true).description('发送附件：把通知里的图片和运行日志随邮件发出'),
  logPreview: Schema.boolean().default(true).description('显示日志预览：把运行日志折叠显示在邮件正文末尾，不受「发送附件」影响'),
  logLines: Schema.natural().min(1).max(1000).default(50).description('日志预览行数：显示日志的最后多少行，最多 1000 行；日志太长时会少于这个数，避免邮件被截断'),
})

function configError(config: ReturnType<typeof Config>) {
  if (Boolean(config.username.trim()) !== Boolean(config.password)) return '请同时填写 SMTP 用户名与授权码'
  if (/[<>]/u.test(config.from)) return '发件人邮箱只填写邮箱地址，名称请填到「发件人名称」'
}

export default function createFeature() {
  return channelFeature({ id: 'notification-smtp', name: 'SMTP 邮件通知', description: '通过 SMTP 服务器发送电子邮件', config: Config,
    available: configError, capabilities: { format: 'text', images: true, texts: true },
    recipient: { label: '收件邮箱', placeholder: '留空发给渠道配置的收件人', pattern: '[^\\s@,;]+@[^\\s@,;]+', patternHint: '形如 name@example.com' },
    async send(config, message, { signal, recipient }) {
      const host = config.host.trim()
      const transport = nodemailer.createTransport({
        host, port: config.port, secure: config.security === 'tls', requireTLS: config.security === 'starttls',
        auth: config.username ? { user: config.username.trim(), pass: config.password } : undefined,
        connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
        disableFileAccess: true, disableUrlAccess: true,
      })
      signal.throwIfAborted()
      const stop = () => transport.close()
      signal.addEventListener('abort', stop, { once: true })
      try {
        const to = recipient ? [recipient.trim()] : config.to.map(addr => addr.trim()).filter(Boolean)
        const attachments = config.attachments ? [
          ...message.images.map((image, index) => ({ cid: `image-${index}@auto-masc`, filename: image.name, content: Buffer.from(image.data), contentType: image.mime })),
          ...message.texts.map(file => ({ filename: file.name, content: file.text, contentType: 'text/plain; charset=utf-8' })),
        ] : []
        const result = await transport.sendMail({ from: { name: config.fromName.trim(), address: config.from.trim() }, to, subject: message.title.replace(/[\r\n]+/gu, ' '), text: message.text,
          html: mailHtml(message, { attached: config.attachments, logLines: config.logPreview ? config.logLines : 0, imageSrc: index => `cid:image-${index}@auto-masc` }), attachments })
        if (!result.accepted.length) throw new NotificationError('SMTP 服务器未接受收件人')
        if (result.rejected.length) throw new NotificationError('SMTP 服务器拒绝了部分收件人')
        return 'submitted'
      } finally {
        signal.removeEventListener('abort', stop)
        transport.close()
      }
    },
  })
}
