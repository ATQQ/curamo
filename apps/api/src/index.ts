import { Elysia } from 'elysia'
import { cors } from '@elysiajs/cors'
import { swagger } from '@elysiajs/swagger'
import { routes } from './routes'
import { initScheduler } from './services/scheduler'
import { taskQueue } from './services/task-queue'

const app = new Elysia()
  .use(cors())
  .use(swagger())
  .use(routes)
  .get('/', () => 'Hello Curamo API')
  .listen(3000)

console.log(
  `🦊 Elysia is running at http://${app.server?.hostname}:${app.server?.port}`
)

// Initialize scheduler on startup
initScheduler().catch(console.error)

// Recover pending tasks on startup
taskQueue.recoverPendingTasks().catch(console.error)

export type App = typeof app
