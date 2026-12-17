import nodemailer from 'nodemailer'
import { Schema } from '@auto-mas/plugin-sdk/server/schema'
import { channelFeature } from '@auto-mas/plugin-sdk/server/notifications/channel'
import { NotificationError } from '@auto-mas/plugin-sdk/server/notifications/service'

const Config = Schema.object({
  host: Schema.string().required().description('SMTP 服务器'),
  port: Schema.natural().min(1).max(65535).default(465).description('SMTP 端口'),
  security: Schema.union(['tls', 'starttls']).default('tls').description('传输加密方式'),
  username: Schema.string().default('').description('SMTP 用户名'),
  password: Schema.string().role('secret').default('').description('SMTP 密码或授权码'),
  from: Schema.string().required().description('发件人邮箱'),
  to: Schema.array(Schema.string().min(1).required()).min(1).required().description('收件人邮箱'),
})

function configError(config: ReturnType<typeof Config>) {
  if (Boolean(config.username.trim()) !== Boolean(config.password)) return '请同时填写 SMTP 用户名与授权码'
}

export default function createFeature() {
  return channelFeature({ id: 'notification-smtp', name: 'SMTP 邮件通知', description: '通过 SMTP 服务器发送电子邮件', config: Config,
    available: configError, capabilities: { format: 'text', images: true },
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
        const result = await transport.sendMail({ from: config.from.trim(), to, subject: message.title.replace(/[\r\n]+/gu, ' '), text: message.text,
          attachments: message.images.map(image => ({ filename: image.name, content: Buffer.from(image.data), contentType: image.mime })) })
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
