<script setup lang="ts">
import { ref, onMounted, computed, onUnmounted } from 'vue'
import { Button } from '@/components/ui/button'
import { Plus, ArrowUpRight, Clock, FileText, CheckCircle2, Rss, Loader2, ListOrdered, AlertCircle, X } from 'lucide-vue-next'
import client from '@/api/client'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import TaskStatusModal from '@/components/TaskStatusModal.vue'

const { t } = useI18n()

const router = useRouter()

const stats = ref({
  totalArticles: 0,
  activeTasks: 0,
  generatingTasks: 0,
  publishedTasks: 0
})

const systemStatus = ref({
  rss: { online: false, label: 'RSS 抓取器' },
  agent: { online: false, label: 'AI Agent (GLM-5)' },
  db: { online: false, label: 'Database (Turso)' }
})

const runningTasks = ref<any[]>([])
const showModal = ref(false)
const modalType = ref('')
const modalTitle = ref('')
let statusInterval: any = null

// 队列状态
const queueStatus = ref({
  queueLength: 0,
  processing: false,
  currentTask: null as { taskId: string; type: string } | null,
  pendingCount: 0,
  processingCount: 0,
  queuedTasks: [] as any[]
})

const groupedTasks = computed(() => {
  const groups: Record<string, number> = {}
  runningTasks.value.forEach(task => {
    groups[task.type] = (groups[task.type] || 0) + 1
  })
  return Object.entries(groups).map(([type, count]) => ({
    type,
    count,
    title: type === 'summarize' ? '文章总结任务' : '其他任务'
  }))
})

const openTaskModal = (type: string, title: string) => {
  modalType.value = type
  modalTitle.value = title
  showModal.value = true
}

// 取消任务
const cancellingTaskId = ref<string | null>(null)

const handleCancelTask = async (taskId: string) => {
  cancellingTaskId.value = taskId
  try {
    await (client['async-tasks'] as any).queue({ taskId }).delete()
    // 刷新状态
    await checkSystemStatus()
  } catch (e) {
    console.error('Failed to cancel task:', e)
  } finally {
    cancellingTaskId.value = null
  }
}

const recentTasks = ref<any[]>([])
const isLoading = ref(true)

const checkSystemStatus = async () => {
  // Check DB connectivity
  try {
    // Simple check using articles endpoint
    await client.articles.get({ query: { limit: '1' } })
    systemStatus.value.db.online = true
  } catch {
    systemStatus.value.db.online = false
  }
  
  // Assume others are online if API is reachable
  systemStatus.value.agent.online = true
  systemStatus.value.rss.online = true
  
  // Fetch running tasks
  try {
    const { data } = await client['async-tasks'].get({
       query: { status: 'processing', limit: '50' }
    })
    if (data) runningTasks.value = data
  } catch (e) {
    console.error(e)
  }
  
  // Fetch queue status
  try {
    const { data } = await (client['async-tasks'] as any).queue.status.get()
    if (data) {
      queueStatus.value = data
    }
  } catch (e) {
    console.error(e)
  }
}

const fetchStats = async () => {
  try {
    // Fetch articles count
    const { data: articles } = await client.articles.get()
    if (articles) {
      stats.value.totalArticles = (articles as any[]).length
    }

    // Check DB connectivity
    try {
      await client.articles.get({ query: { limit: '1' } }) // Use articles endpoint to check DB
      systemStatus.value.db.online = true
    } catch {
      systemStatus.value.db.online = false
    }

    // Fetch tasks stats
    const { data: tasks } = await client.tasks.get()
    if (tasks) {
      const taskList = tasks as any[]
      stats.value.activeTasks = taskList.filter(t => t.status !== 'published').length
      stats.value.generatingTasks = taskList.filter(t => t.status === 'generated').length
      stats.value.publishedTasks = taskList.filter(t => t.status === 'published').length
      
      // Get recent tasks (last 3)
      recentTasks.value = taskList
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 3)
    }
  } catch (err) {
    console.error('Failed to fetch dashboard stats:', err)
  } finally {
    isLoading.value = false
  }
}

onMounted(() => {
  fetchStats()
  checkSystemStatus()
  statusInterval = setInterval(checkSystemStatus, 5000)
})

onUnmounted(() => {
  if (statusInterval) clearInterval(statusInterval)
})
</script>

<template>
  <div class="space-y-8">
    <!-- Header -->
    <div class="flex items-center justify-between">
      <div>
        <h1 class="text-3xl font-bold tracking-tight text-foreground">{{ $t('dashboard.title') }}</h1>
        <p class="text-muted-foreground mt-1">{{ $t('dashboard.welcome') }}</p>
      </div>
      <div class="flex items-center gap-3">
        <Button variant="outline" @click="router.push('/tasks')">
          {{ $t('dashboard.viewReports') }}
        </Button>
        <Button class="shadow-sm" @click="router.push('/tasks')">
          <Plus class="mr-2 h-4 w-4" />
          {{ $t('dashboard.newTask') }}
        </Button>
      </div>
    </div>

    <!-- Stats Grid -->
    <div class="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
      <div class="rounded-xl border border-border/50 bg-card text-card-foreground shadow-sm p-6 hover:shadow-md transition-shadow duration-200">
        <div class="flex flex-row items-center justify-between space-y-0 pb-2">
          <h3 class="tracking-tight text-sm font-medium text-muted-foreground">{{ $t('dashboard.stats.totalArticles') }}</h3>
          <FileText class="h-4 w-4 text-muted-foreground" />
        </div>
        <div class="text-2xl font-bold">{{ stats.totalArticles }}</div>
        <p class="text-xs text-muted-foreground mt-1 flex items-center">
          <span class="text-emerald-600 flex items-center mr-1">
            <ArrowUpRight class="h-3 w-3 mr-0.5" /> +12%
          </span>
          {{ $t('dashboard.stats.fromLastMonth') }}
        </p>
      </div>
      
      <div class="rounded-xl border border-border/50 bg-card text-card-foreground shadow-sm p-6 hover:shadow-md transition-shadow duration-200">
        <div class="flex flex-row items-center justify-between space-y-0 pb-2">
          <h3 class="tracking-tight text-sm font-medium text-muted-foreground">{{ $t('dashboard.stats.activeTasks') }}</h3>
          <Clock class="h-4 w-4 text-muted-foreground" />
        </div>
        <div class="text-2xl font-bold">{{ stats.activeTasks }}</div>
        <p class="text-xs text-muted-foreground mt-1">
          {{ stats.generatingTasks }} {{ $t('dashboard.stats.generating') }}
        </p>
      </div>

      <div class="rounded-xl border border-border/50 bg-card text-card-foreground shadow-sm p-6 hover:shadow-md transition-shadow duration-200">
        <div class="flex flex-row items-center justify-between space-y-0 pb-2">
          <h3 class="tracking-tight text-sm font-medium text-muted-foreground">{{ $t('dashboard.stats.published') }}</h3>
          <CheckCircle2 class="h-4 w-4 text-muted-foreground" />
        </div>
        <div class="text-2xl font-bold">{{ stats.publishedTasks }}</div>
        <p class="text-xs text-muted-foreground mt-1 flex items-center">
          <span class="text-emerald-600 flex items-center mr-1">
            <ArrowUpRight class="h-3 w-3 mr-0.5" /> +4%
          </span>
          {{ $t('dashboard.stats.fromLastWeek') }}
        </p>
      </div>
      
      <!-- Quick Action Card -->
      <div 
        @click="router.push('/sources')"
        class="rounded-xl border border-dashed border-border bg-muted/5 p-6 flex flex-col justify-center items-center text-center hover:bg-muted/10 transition-colors cursor-pointer group"
      >
        <div class="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center mb-3 group-hover:scale-110 transition-transform">
          <Plus class="h-5 w-5 text-primary" />
        </div>
        <h3 class="font-medium text-foreground">{{ $t('dashboard.stats.createSource') }}</h3>
        <p class="text-xs text-muted-foreground mt-1">{{ $t('dashboard.stats.addSourceDesc') }}</p>
      </div>
    </div>

    <!-- Recent Activity Section -->
    <div class="grid gap-6 md:grid-cols-2 lg:grid-cols-7">
      <div class="col-span-4 rounded-xl border border-border/50 bg-card text-card-foreground shadow-sm">
        <div class="p-6 pb-3">
          <h3 class="text-lg font-semibold leading-none tracking-tight">{{ $t('dashboard.recentTasks.title') }}</h3>
          <p class="text-sm text-muted-foreground mt-1.5">
            {{ $t('dashboard.recentTasks.remaining', { count: stats.activeTasks }) }}
          </p>
        </div>
        <div class="p-6 pt-0">
          <div class="space-y-4">
            <div v-if="recentTasks.length === 0" class="text-sm text-muted-foreground text-center py-4">
              No recent tasks found.
            </div>
            <div v-for="task in recentTasks" :key="task.id" 
              class="flex items-center justify-between border-b border-border/40 pb-4 last:border-0 last:pb-0 cursor-pointer hover:bg-slate-50/50 -mx-2 px-2 rounded-lg transition-colors"
              @click="router.push(`/tasks/${task.id}`)"
            >
              <div class="flex items-center gap-4">
                <div class="h-9 w-9 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center text-xs font-bold">
                  {{ task.title.substring(0, 2).toUpperCase() }}
                </div>
                <div class="space-y-1">
                  <p class="text-sm font-medium leading-none">{{ task.title }}</p>
                  <p class="text-xs text-muted-foreground">Created: {{ new Date(task.createdAt).toLocaleDateString() }}</p>
                </div>
              </div>
              <div class="text-xs font-medium px-2.5 py-0.5 rounded-full"
                :class="{
                  'bg-yellow-100 text-yellow-700': task.status === 'draft',
                  'bg-blue-100 text-blue-700': task.status === 'generated',
                  'bg-emerald-100 text-emerald-700': task.status === 'published'
                }"
              >
                {{ task.status.charAt(0).toUpperCase() + task.status.slice(1) }}
              </div>
            </div>
          </div>
        </div>
      </div>
      
      <div class="col-span-3 rounded-xl border border-border/50 bg-card text-card-foreground shadow-sm">
        <div class="p-6 pb-3">
           <h3 class="text-lg font-semibold leading-none tracking-tight">{{ $t('dashboard.systemStatus.title') }}</h3>
           <p class="text-sm text-muted-foreground mt-1.5">{{ $t('dashboard.systemStatus.engine') }}</p>
        </div>
        <div class="p-6 pt-0 space-y-4">
          <div v-for="(status, key) in systemStatus" :key="key" class="flex items-center justify-between">
             <div class="flex items-center gap-2 text-sm">
                <div class="h-2 w-2 rounded-full" :class="status.online ? 'bg-emerald-500 animate-pulse' : 'bg-red-500'"></div>
                <span>{{ status.label }}</span>
             </div>
             <span class="text-xs font-medium" :class="status.online ? 'text-emerald-600' : 'text-red-600'">
                {{ status.online ? $t('dashboard.systemStatus.online') : $t('dashboard.systemStatus.idle') }}
             </span>
          </div>

          <!-- AI Task Queue -->
          <div class="pt-4 border-t">
            <div class="flex items-center gap-2 mb-3">
              <ListOrdered class="h-4 w-4 text-blue-500" />
              <span class="text-sm font-medium">{{ $t('dashboard.queue.title') || 'AI 任务队列' }}</span>
            </div>
            
            <!-- Queue Status -->
            <div class="space-y-2 text-sm">
              <!-- Current Task -->
              <div v-if="queueStatus.processing && queueStatus.currentTask" class="flex items-center justify-between p-2 rounded-lg bg-blue-50 border border-blue-100">
                <div class="flex items-center gap-2">
                  <Loader2 class="h-4 w-4 text-blue-500 animate-spin" />
                  <span class="text-blue-700">{{ $t('dashboard.queue.processing') || '处理中' }}</span>
                </div>
                <span class="text-xs text-blue-600 font-mono">{{ queueStatus.currentTask.taskId.substring(0, 8) }}</span>
              </div>
              
              <!-- Pending Tasks -->
              <div v-if="queueStatus.pendingCount > 0" class="flex items-center justify-between p-2 rounded-lg bg-amber-50 border border-amber-100">
                <div class="flex items-center gap-2">
                  <Clock class="h-4 w-4 text-amber-500" />
                  <span class="text-amber-700">{{ $t('dashboard.queue.pending') || '等待中' }}</span>
                </div>
                <span class="text-xs text-amber-600 font-semibold">{{ queueStatus.pendingCount }} {{ $t('dashboard.queue.tasks') || '个任务' }}</span>
              </div>
              
              <!-- Empty Queue -->
              <div v-if="!queueStatus.processing && queueStatus.pendingCount === 0" class="flex items-center justify-center p-2 rounded-lg bg-slate-50 border border-slate-100 text-slate-500 text-xs">
                <CheckCircle2 class="h-4 w-4 mr-1 text-slate-400" />
                {{ $t('dashboard.queue.empty') || '队列为空，无待处理任务' }}
              </div>
              
              <!-- Error indicator -->
              <div v-if="queueStatus.processingCount > 1" class="flex items-center gap-2 p-2 rounded-lg bg-red-50 border border-red-100 text-red-600 text-xs">
                <AlertCircle class="h-4 w-4" />
                {{ $t('dashboard.queue.error') || '检测到异常：多个任务同时处理中' }}
              </div>
            </div>
          </div>

          <!-- Async Tasks -->
          <div v-if="runningTasks.length > 0" class="pt-4 border-t space-y-2">
             <div class="text-xs font-semibold text-muted-foreground">{{ $t('dashboard.queue.running') || '正在运行的任务' }}</div>
             <div v-for="taskGroup in groupedTasks" :key="taskGroup.type" 
                  class="flex items-center justify-between text-sm py-1 cursor-pointer hover:bg-muted/50 rounded px-1 group"
                  @click="openTaskModal(taskGroup.type, taskGroup.title)">
                <span class="truncate max-w-[150px] group-hover:text-primary transition-colors">{{ taskGroup.title }}</span>
                <span class="text-xs text-blue-500 flex items-center gap-1">
                   <Loader2 class="h-3 w-3 animate-spin" />
                   {{ taskGroup.count }}{{ $t('dashboard.queue.inProgress') || '个进行中' }}
                </span>
             </div>
          </div>
          
          <div class="pt-2">
            <Button variant="ghost" size="sm" class="w-full text-xs h-7" @click="openTaskModal('summarize', $t('dashboard.queue.summarizeTasks') || '文章总结任务')">
               {{ $t('dashboard.queue.viewHistory') || '查看任务历史' }}
            </Button>
         </div>
        </div>
      </div>
    </div>
  </div>

  <TaskStatusModal :open="showModal" @update:open="showModal = $event" :type="modalType" :title="modalTitle" />
</template>
