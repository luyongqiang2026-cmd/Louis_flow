import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  FolderOutput,
  Languages,
  Loader2,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Scissors,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Undo2,
  Wrench,
  X,
} from 'lucide-react';

import {
  AI_SKILL_LIST,
  buildActiveSkillsPrompt,
  type AiSkillId,
} from '../lib/aiSkills';
import {
  buildCompactSpeechEvidence,
  buildProjectContextSummary,
  executeAgentCommand,
  executeAgentCommandAsync,
  getLastSpeechAnalysis,
  OPENAI_AGENT_TOOLS,
  parseNaturalLanguageCommand,
  previewAgentCommandSummary,
  type ExecutedActionRecord,
} from '../lib/commandBus';
import { isMutatingAgentTool, parseActionBlocks } from '../lib/aiActionParser';
import { useI18n } from '../lib/i18n';
import { backend, isTauriRuntime, onAiChatStream } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';
import type {
  AgentBridgeStatus,
  AgentHealthItem,
  LlmChatResponse,
  LocalAgentInfo,
  Project,
  ReviewFrame,
} from '../types/project';

interface AiCommandModalProps {
  open: boolean;
  onClose: () => void;
}

type AiMode = 'local-agent' | 'llm-api' | 'offline';
type LlmPresetId = 'deepseek' | 'openai' | 'gemini' | 'ollama' | 'custom';

interface LlmConfig {
  preset: LlmPresetId;
  baseUrl: string;
  model: string;
  apiKey: string;
}

/** 待用户确认后再应用到时间轴的 AI 变更命令 */
interface PendingEditItem {
  tool: string;
  args: Record<string, unknown>;
  preview: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  actions?: ExecutedActionRecord[];
  pendingEdits?: PendingEditItem[];
  /** 本轮 AI 执行前后的工程引用：仅用于判断本轮是否真正改动了工程、以及准确撤销本轮修改 */
  beforeProject?: Project;
  afterProject?: Project;
  /** AI 输出的动作块 JSON 解析失败警告与原始片段 */
  actionWarnings?: string[];
  failedBlocks?: string[];
  reviewFrames?: ReviewFrame[];
  activeTool?: string | null;
  error?: string | null;
  streaming?: boolean;
  providerLabel?: string;
}

const LLM_STORAGE_KEY = 'louisflow.ai.llmConfig.v1';
const MODE_STORAGE_KEY = 'louisflow.ai.mode.v1';
const AGENT_STORAGE_KEY = 'louisflow.ai.localAgentId.v1';
const SKILLS_STORAGE_KEY = 'louisflow.ai.skills.v1';
const CONFIRM_EDITS_STORAGE_KEY = 'louisflow.ai.confirmEdits.v1';

const LLM_PRESETS: Record<
  LlmPresetId,
  { label: string; baseUrl: string; model: string; requiresKey: boolean }
> = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    requiresKey: true,
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    requiresKey: true,
  },
  gemini: {
    label: 'Gemini API',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    requiresKey: true,
  },
  ollama: {
    label: 'Ollama 本地',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    requiresKey: false,
  },
  custom: {
    label: '自定义',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    requiresKey: true,
  },
};

const FALLBACK_LOCAL_AGENTS: LocalAgentInfo[] = [
  {
    id: 'agy',
    name: 'Antigravity CLI',
    command: 'agy',
    found: false,
    resolvedPath: null,
    version: null,
    supportsMcp: true,
    noteZh: '官方无头流式模式（stream-json），合规复用本机登录态，支持多轮续聊',
    noteEn: 'Official headless stream-json mode, reuses local sign-in compliantly',
  },
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    found: false,
    resolvedPath: null,
    version: null,
    supportsMcp: true,
    noteZh: '官方流式 CLI，自动挂载 LouisFlow 本地 MCP 服务实时操控时间轴',
    noteEn: 'Official streaming CLI with auto-attached LouisFlow local MCP server',
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    command: 'codex',
    found: false,
    resolvedPath: null,
    version: null,
    supportsMcp: false,
    noteZh: '官方 codex exec --json 流式调用，支持多轮上下文与结构化剪辑指令',
    noteEn: 'Official codex exec --json streaming with multi-turn thread resume',
  },
  {
    id: 'opencode',
    name: 'OpenCode CLI',
    command: 'opencode',
    found: false,
    resolvedPath: null,
    version: null,
    supportsMcp: false,
    noteZh: '官方 opencode run --format json 流式调用，支持 --session 多轮续聊与多模型切换',
    noteEn: 'Official opencode run --format json streaming with --session resume',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    command: 'gemini',
    found: false,
    resolvedPath: null,
    version: null,
    supportsMcp: false,
    noteZh: '官方 Gemini CLI 命令行调用，支持结构化剪辑指令自动执行',
    noteEn: 'Official Gemini CLI invocation with structured timeline actions',
  },
];

const QUICK_PROMPTS_ZH: Record<AiMode, string[]> = {
  'local-agent': [
    '帮我总结当前工程的时间轴结构，给出剪辑建议',
    '切换到 9:16 竖屏，并在 0 秒加一条「欢迎观看本期教程」字幕',
    '把 5 到 15 秒标记为重点区间并设为试导出范围',
    '对主画面执行智能聚焦并告诉我结果',
  ],
  'llm-api': [
    '分析当前时间轴状态，帮我规划分段标记',
    '切换 9:16 竖屏并添加开场字幕「3分钟快速上手」',
    '将导出区间设为 5 到 20 秒并添加一个范围标记',
    '在播放头切开片段并尝试执行智能聚焦',
  ],
  offline: ['在播放头切开', '修剪开头', '智能聚焦', '区间 5 到 15 秒', '竖屏 9:16', '标记 重点'],
};

const QUICK_PROMPTS_EN: Record<AiMode, string[]> = {
  'local-agent': [
    'Summarize my current timeline and suggest quick edits',
    'Switch to 9:16 vertical and add a subtitle "Welcome!" at 0s',
    'Mark 5 to 15s as a highlight range and set it as export In/Out',
    'Run auto-zoom on the main clip',
  ],
  'llm-api': [
    'Inspect my project summary and suggest chapter markers',
    'Switch canvas to 9:16 and add subtitle "Quick Walkthrough"',
    'Set export range from 5s to 20s and add a range marker',
    'Split at playhead and apply auto-zoom',
  ],
  offline: ['split', 'trim start', 'auto zoom', 'range 5 to 15s', '9:16', 'mark key point'],
};

function loadInitialLlmConfig(): LlmConfig {
  try {
    const raw = localStorage.getItem(LLM_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LlmConfig>;
      const preset: LlmPresetId =
        parsed.preset && parsed.preset in LLM_PRESETS ? parsed.preset : 'deepseek';
      return {
        preset,
        baseUrl: parsed.baseUrl || LLM_PRESETS[preset].baseUrl,
        model: parsed.model || LLM_PRESETS[preset].model,
        apiKey: parsed.apiKey || '',
      };
    }
  } catch {
    // 忽略本地存储读取异常
  }
  return {
    preset: 'deepseek',
    baseUrl: LLM_PRESETS.deepseek.baseUrl,
    model: LLM_PRESETS.deepseek.model,
    apiKey: '',
  };
}

function loadInitialMode(): AiMode {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY) as AiMode | null;
    if (saved === 'local-agent' || saved === 'llm-api' || saved === 'offline') {
      return saved;
    }
  } catch {
    // 忽略
  }
  return 'local-agent';
}

function loadInitialSkills(): AiSkillId[] {
  try {
    const raw = localStorage.getItem(SKILLS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (id): id is AiSkillId => id === 'speech-cut' || id === 'bilingual-subtitles'
        );
      }
    }
  } catch {
    // 忽略
  }
  return ['speech-cut', 'bilingual-subtitles'];
}

/**
 * 内置 AI 剪辑对话助手（右侧停靠面板，Ctrl+K 或顶栏一键唤出）
 * 三模式统一架构：
 * 1. 本地智能体：调用本机官方原版 CLI（Antigravity / Claude Code / Codex / OpenCode / Gemini），不碰 OAuth 凭证；
 * 2. 大模型 API：OpenAI 兼容接口（DeepSeek / OpenAI / Gemini / Ollama 本地）+ 原生多轮 Function Calling + 画面抽帧审阅；
 * 3. 离线指令与本地 MCP 桥接（127.0.0.1:47321）+ 内置本地 Skill 导出。
 */
export function AiCommandModal({ open, onClose }: AiCommandModalProps) {
  const { locale, bi } = useI18n();
  const showToast = useProjectStore((s) => s.showToast);
  const undo = useProjectStore((s) => s.undo);
  const restoreProjectSnapshot = useProjectStore((s) => s.restoreProjectSnapshot);

  const [mode, setMode] = useState<AiMode>(loadInitialMode);
  const [activeSkills, setActiveSkills] = useState<AiSkillId[]>(loadInitialSkills);
  const [agents, setAgents] = useState<LocalAgentInfo[]>(FALLBACK_LOCAL_AGENTS);
  const [detecting, setDetecting] = useState(false);
  /** 本地 CLI 一键环境体检结果与面板展开状态 */
  const [healthItems, setHealthItems] = useState<AgentHealthItem[] | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [showHealth, setShowHealth] = useState(false);
  /** AI 破坏性/变更类修改是否先在界面预览、由用户确认后再应用（默认开启） */
  const [confirmEdits, setConfirmEdits] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem(CONFIRM_EDITS_STORAGE_KEY);
      return v === null ? true : v === '1';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(CONFIRM_EDITS_STORAGE_KEY, confirmEdits ? '1' : '0');
    } catch {
      // 忽略存储失败
    }
  }, [confirmEdits]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => {
    try {
      return localStorage.getItem(AGENT_STORAGE_KEY) || 'agy';
    } catch {
      return 'agy';
    }
  });
  const [agentModel, setAgentModel] = useState('');
  const [agentCustomPath, setAgentCustomPath] = useState('');
  const [showAgentAdvanced, setShowAgentAdvanced] = useState(false);
  const [conversationIds, setConversationIds] = useState<Record<string, string>>({});

  const [llmConfig, setLlmConfig] = useState<LlmConfig>(loadInitialLlmConfig);
  const [showLlmConfig, setShowLlmConfig] = useState<boolean>(() => {
    const init = loadInitialLlmConfig();
    return LLM_PRESETS[init.preset].requiresKey && !init.apiKey.trim();
  });
  const [showApiKey, setShowApiKey] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const activeRequestIdRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const [bridge, setBridge] = useState<AgentBridgeStatus | null>(null);
  const [togglingBridge, setTogglingBridge] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [exportingSkills, setExportingSkills] = useState(false);
  const [exportedSkillsDir, setExportedSkillsDir] = useState<string | null>(null);

  const inTauri = isTauriRuntime();

  const selectedAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) ?? agents[0],
    [agents, selectedAgentId]
  );

  // 持久化模式与配置
  useEffect(() => {
    try {
      localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch {}
  }, [mode]);

  useEffect(() => {
    try {
      localStorage.setItem(SKILLS_STORAGE_KEY, JSON.stringify(activeSkills));
    } catch {}
  }, [activeSkills]);

  useEffect(() => {
    try {
      localStorage.setItem(AGENT_STORAGE_KEY, selectedAgentId);
    } catch {}
  }, [selectedAgentId]);

  useEffect(() => {
    try {
      localStorage.setItem(LLM_STORAGE_KEY, JSON.stringify(llmConfig));
    } catch {}
  }, [llmConfig]);

  // 自动滚动到最新消息
  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, open]);

  // 打开面板时探测本机 CLI 与本地 MCP 桥接状态
  const refreshLocalAgents = async () => {
    if (!inTauri) return;
    setDetecting(true);
    try {
      const list = await backend.detectLocalAgents();
      if (list.length > 0) {
        setAgents(list);
        // 如果当前选中的未安装而列表里有已安装的，自动切到第一个可用项
        const currentOk = list.some((a) => a.id === selectedAgentId && a.found);
        if (!currentOk) {
          const firstFound = list.find((a) => a.found);
          if (firstFound) setSelectedAgentId(firstFound.id);
        }
      }
    } catch {
      // 保留默认列表
    } finally {
      setDetecting(false);
    }
  };

  useEffect(() => {
    if (!open || !inTauri) return;
    refreshLocalAgents();
    backend.getAgentBridgeStatus().then(setBridge).catch(() => {});
  }, [open, inTauri]);

  // 监听后端流式聊天事件
  useEffect(() => {
    if (!inTauri) return;
    let unlisten: (() => void) | undefined;
    onAiChatStream((ev) => {
      if (!activeRequestIdRef.current || ev.requestId !== activeRequestIdRef.current) return;
      if (ev.conversationId) {
        setConversationIds((prev) => ({ ...prev, [selectedAgentId]: ev.conversationId! }));
      }
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== ev.requestId) return m;
          return {
            ...m,
            content: ev.delta ? `${m.content}${ev.delta}` : m.content,
            activeTool: ev.done ? null : ev.toolName ?? m.activeTool,
            streaming: !ev.done,
            error: ev.error ?? m.error,
          };
        })
      );
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, [inTauri, selectedAgentId]);

  if (!open) return null;

  const toggleSkill = (id: AiSkillId) => {
    setActiveSkills((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleExportSkills = async () => {
    if (!inTauri || exportingSkills) return;
    setExportingSkills(true);
    try {
      const dir = await backend.exportBuiltinSkills();
      setExportedSkillsDir(dir);
      showToast('success', bi(`已导出本地 Skill 至：${dir}`, `Exported local Skills to: ${dir}`));
    } catch (err) {
      showToast('error', bi(`导出 Skill 失败：${String(err)}`, `Export failed: ${String(err)}`));
    } finally {
      setExportingSkills(false);
    }
  };

  const handleToggleBridge = async () => {
    if (!inTauri || togglingBridge) return;
    setTogglingBridge(true);
    try {
      const next = await backend.toggleAgentBridge(!(bridge?.running ?? false));
      setBridge(next);
      showToast(
        next.running ? 'success' : 'info',
        next.running
          ? bi(`本地 MCP 桥接已启动：${next.endpoint}`, `MCP bridge started: ${next.endpoint}`)
          : bi('本地 MCP 桥接已关闭', 'MCP bridge stopped')
      );
    } catch (err) {
      showToast('error', bi(`切换桥接失败：${String(err)}`, `Bridge toggle failed: ${String(err)}`));
    } finally {
      setTogglingBridge(false);
    }
  };

  const handleCopyMcpSnippet = () => {
    const snippet = JSON.stringify(
      {
        mcpServers: {
          louisflow: {
            command: 'node',
            args: ['scripts/louisflow-mcp.mjs'],
            env: { LOUISFLOW_BRIDGE_URL: bridge?.endpoint || 'http://127.0.0.1:47321' },
          },
        },
      },
      null,
      2
    );
    navigator.clipboard?.writeText(snippet).then(() => {
      setCopiedMcp(true);
      showToast('success', bi('已复制 MCP 配置 JSON', 'Copied MCP config JSON'));
      setTimeout(() => setCopiedMcp(false), 1800);
    });
  };

  const handleStop = () => {
    if (activeRequestIdRef.current && inTauri) {
      backend.cancelLocalAgentTurn(activeRequestIdRef.current).catch(() => {});
    }
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setBusy(false);
  };

  const handleClearChat = () => {
    setMessages([]);
    setConversationIds((prev) => {
      const copy = { ...prev };
      delete copy[selectedAgentId];
      return copy;
    });
  };

  const handleSelectPreset = (preset: LlmPresetId) => {
    const p = LLM_PRESETS[preset];
    setLlmConfig((prev) => ({
      ...prev,
      preset,
      baseUrl: p.baseUrl,
      model: p.model,
    }));
  };

  /** 模式 1：本地官方智能体 CLI（Antigravity / Claude Code / Codex / OpenCode / Gemini） */
  const runLocalAgent = async (
    text: string,
    opts?: {
      displayText?: string;
      extraSkills?: AiSkillId[];
      preAnalyze?: 'speech-cut' | 'bilingual-subtitles';
    }
  ) => {
    const reqId = `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const userMsg: ChatMessage = {
      id: `${reqId}_u`,
      role: 'user',
      content: opts?.displayText || text,
    };
    const assistantMsg: ChatMessage = {
      id: reqId,
      role: 'assistant',
      content: '',
      streaming: true,
      activeTool: opts?.preAnalyze ? 'analyze_speech_edits' : null,
      providerLabel: selectedAgent?.name || selectedAgentId,
    };

    setMessages((prev) => [...prev, userMsg, assistantMsg]);

    if (!inTauri) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === reqId
            ? {
                ...m,
                streaming: false,
                activeTool: null,
                error: bi(
                  '浏览器预览模式无法启动本机 CLI 进程，请在桌面端 LouisFlow 中使用，或切换到「大模型 API / 离线指令」模式。',
                  'Local CLI processes require the LouisFlow desktop app. Switch to "LLM API" or "Offline" in web preview.'
                ),
              }
            : m
        )
      );
      return;
    }

    setBusy(true);
    activeRequestIdRef.current = reqId;
    // 将本轮 AI 所有多步工具修改合并为一条历史记录，方便一次 Ctrl+Z 或消息按钮完整撤销
    const turnBeforeProject = useProjectStore.getState().project;
    useProjectStore.getState().beginHistoryBatch();
    try {
      let promptToSend = text;

      // 一键粗剪 / 双语字幕时，先在本机确定性提取词表/气口或现有字幕证据，
      // 确保非 MCP 本地 CLI（Codex / OpenCode / Gemini / agy）也能直接精准产出动作块
      if (opts?.preAnalyze === 'speech-cut') {
        const analysisRes = await executeAgentCommandAsync({
          tool: 'analyze_speech_edits',
          args: { runWhisper: true },
        });
        const cached = getLastSpeechAnalysis();
        if (analysisRes.ok && cached) {
          promptToSend =
            `${text}\n\n` +
            `[Precomputed Speech Evidence JSON]\n${buildCompactSpeechEvidence(cached)}\n\n` +
            `Please apply the Speech Rough-Cut skill above. Emit a \`\`\`louisflow-actions\`\`\` JSON array with a single \`cut_time_ranges\` action (using \`pauseIds\`, \`wordRanges\`, or \`ranges\`) and briefly summarize what you cut.`;
        } else {
          promptToSend = `${text}\n\n[Note: Pre-analysis returned: ${analysisRes.message}]`;
        }
        setMessages((prev) =>
          prev.map((m) => (m.id === reqId ? { ...m, activeTool: null } : m))
        );
      } else if (opts?.preAnalyze === 'bilingual-subtitles') {
        const existingSubs = useProjectStore.getState().project.timeline.subtitleTrack;
        if (existingSubs.length > 0) {
          const subsRes = executeAgentCommand({
            tool: 'get_subtitles',
            args: { fromIndex: 0, limit: 200 },
          });
          promptToSend =
            `${text}\n\n` +
            `[Existing Subtitles JSON]\n${JSON.stringify(subsRes.data)}\n\n` +
            `Please apply the Bilingual Subtitles skill: fix obvious ASR typos in \`text\` and provide crisp, natural bilingual \`secondaryText\` via a \`\`\`louisflow-actions\`\`\` JSON array calling \`update_subtitles_text\`.`;
        } else {
          const analysisRes = await executeAgentCommandAsync({
            tool: 'analyze_speech_edits',
            args: { runWhisper: true },
          });
          const cached = getLastSpeechAnalysis();
          if (analysisRes.ok && cached && cached.words.length > 0) {
            promptToSend =
              `${text}\n\n` +
              `[Precomputed Word Timestamps JSON]\n${buildCompactSpeechEvidence(cached)}\n\n` +
              `Please apply the Bilingual Subtitles skill: segment words naturally using \`fromWord\`..\`toWord\`, fix obvious typos in \`text\`, and add natural bilingual \`secondaryText\` via a \`\`\`louisflow-actions\`\`\` JSON array calling \`set_subtitles_from_words\`.`;
          } else {
            promptToSend = `${text}\n\n[Note: Pre-analysis returned: ${analysisRes.message}]`;
          }
        }
        setMessages((prev) =>
          prev.map((m) => (m.id === reqId ? { ...m, activeTool: null } : m))
        );
      }

      const effectiveSkills: AiSkillId[] = Array.from(
        new Set([...activeSkills, ...(opts?.extraSkills ?? [])])
      );
      const skillInstructions = buildActiveSkillsPrompt(effectiveSkills);

      const res = await backend.sendLocalAgentTurn({
        requestId: reqId,
        agentId: selectedAgentId,
        prompt: promptToSend,
        conversationId: conversationIds[selectedAgentId] ?? null,
        model: agentModel.trim() || null,
        customPath: agentCustomPath.trim() || null,
        projectContext: buildProjectContextSummary(),
        skillInstructions: skillInstructions || null,
      });

      if (res.conversationId) {
        setConversationIds((prev) => ({ ...prev, [selectedAgentId]: res.conversationId! }));
      }
      // 本地智能体运行期间可能已自动开启 MCP 桥接，刷新底部状态
      backend.getAgentBridgeStatus().then(setBridge).catch(() => {});

      const {
        cleanText,
        payloads,
        warnings,
        failedBlocks,
      } = parseActionBlocks(res.reply || '');
      const actions: ExecutedActionRecord[] = [];
      const staged: PendingEditItem[] = [];
      if (confirmEdits) {
        // 确认模式：只读/指针类工具立即执行供模型推理，变更类工具先放入待确认卡片
        for (const p of payloads) {
          if (isMutatingAgentTool(p.tool)) {
            staged.push({
              tool: p.tool,
              args: p.args ?? {},
              preview: previewAgentCommandSummary(p, locale),
            });
          } else {
            const r = await executeAgentCommandAsync(p);
            actions.push({ tool: p.tool, ok: r.ok, message: r.message });
          }
        }
      } else {
        for (const p of payloads) {
          const r = await executeAgentCommandAsync(p);
          actions.push({ tool: p.tool, ok: r.ok, message: r.message });
        }
      }
      const turnAfterProject = useProjectStore.getState().project;
      if (staged.length > 0) {
        showToast(
          'info',
          bi(
            `有 ${staged.length} 项修改已生成预览，请在下方点击「应用修改」`,
            `${staged.length} proposed edit(s) awaiting your confirmation below`
          )
        );
      }
      if (actions.length > 0) {
        const okCount = actions.filter((a) => a.ok).length;
        showToast(
          okCount > 0 ? 'success' : 'info',
          bi(
            `AI 已执行 ${okCount}/${actions.length} 项时间轴操作`,
            `AI ran ${okCount}/${actions.length} timeline action(s)`
          )
        );
      }
      if (warnings.length > 0) {
        showToast(
          'error',
          bi(
            `有 ${warnings.length} 段指令因格式异常未执行，可点击下方「修复重试」`,
            `${warnings.length} action block(s) had invalid format and were skipped. Use Retry below.`
          )
        );
      }

      setMessages((prev) =>
        prev.map((m) =>
          m.id === reqId
            ? {
                ...m,
                content:
                  cleanText ||
                  (actions.length > 0
                    ? bi('已按指令完成时间轴修改。', 'Applied timeline edits.')
                    : m.content),
                actions: actions.length > 0 ? actions : undefined,
                pendingEdits: staged.length > 0 ? staged : undefined,
                beforeProject: turnBeforeProject,
                afterProject: turnAfterProject,
                actionWarnings: warnings.length > 0 ? warnings : undefined,
                failedBlocks: failedBlocks.length > 0 ? failedBlocks : undefined,
                activeTool: null,
                streaming: false,
                error: res.ok ? null : res.error || bi('调用失败', 'Execution failed'),
              }
            : m
        )
      );
    } catch (err) {
      const partialAfter = useProjectStore.getState().project;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === reqId
            ? {
                ...m,
                beforeProject: turnBeforeProject,
                afterProject: partialAfter,
                streaming: false,
                activeTool: null,
                error: String(err),
              }
            : m
        )
      );
    } finally {
      useProjectStore.getState().endHistoryBatch();
      activeRequestIdRef.current = null;
      setBusy(false);
    }
  };

  /** 模式 2：OpenAI 兼容大模型 API + 原生多轮 Function Calling（支持按需多模态抽帧审阅） */
  const runLlmApi = async (
    text: string,
    opts?: { displayText?: string; extraSkills?: AiSkillId[] }
  ) => {
    const presetMeta = LLM_PRESETS[llmConfig.preset];
    if (presetMeta.requiresKey && !llmConfig.apiKey.trim()) {
      setShowLlmConfig(true);
      showToast(
        'info',
        bi('请先填写 API Key（本地 Ollama 无需 Key）', 'Please enter an API Key first (Ollama needs none)')
      );
      return;
    }

    const reqId = `llm_${Date.now().toString(36)}`;
    const userMsg: ChatMessage = {
      id: `${reqId}_u`,
      role: 'user',
      content: opts?.displayText || text,
    };
    const assistantMsg: ChatMessage = {
      id: reqId,
      role: 'assistant',
      content: '',
      streaming: true,
      providerLabel: `${LLM_PRESETS[llmConfig.preset].label} · ${llmConfig.model}`,
    };
    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setBusy(true);

    const effectiveSkills: AiSkillId[] = Array.from(
      new Set([...activeSkills, ...(opts?.extraSkills ?? [])])
    );
    const skillPrompt = buildActiveSkillsPrompt(effectiveSkills);

    const systemPrompt =
      `You are LouisFlow's built-in video editing assistant. Reply concisely in ${locale === 'zh' ? 'Chinese' : 'English'}. ` +
      `Use the provided timeline tools whenever the user asks to inspect, rough-cut, caption, or edit the project. ` +
      `Current project state: ${buildProjectContextSummary()}` +
      (confirmEdits
        ? ' IMPORTANT: mutating timeline tools are staged for user approval and NOT applied immediately. After calling them once, summarize the proposed changes clearly and stop calling mutating tools.'
        : '') +
      (skillPrompt ? `\n\n[Active LouisFlow Local Skills]\n${skillPrompt}` : '');

    const historyPayload: Array<Record<string, unknown>> = [
      { role: 'system', content: systemPrompt },
      ...messages
        .filter((m) => !m.error && m.content.trim())
        .slice(-10)
        .map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: text },
    ];

    const allExecuted: ExecutedActionRecord[] = [];
    const stagedEdits: PendingEditItem[] = [];
    const collectedFrames: ReviewFrame[] = [];
    let finalReply = '';
    let finalReasoning: string | undefined;

    const callOnce = async (msgs: Array<Record<string, unknown>>): Promise<LlmChatResponse> => {
      if (inTauri) {
        return backend.sendLlmApiChat({
          baseUrl: llmConfig.baseUrl,
          apiKey: llmConfig.apiKey,
          model: llmConfig.model,
          messages: msgs,
          tools: OPENAI_AGENT_TOOLS,
          temperature: 0.3,
        });
      }
      // 浏览器预览模式直接 fetch（支持本地 Ollama / 允许 CORS 的端点）
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const base = llmConfig.baseUrl.trim().replace(/\/+$/, '');
      const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (llmConfig.apiKey.trim()) headers.Authorization = `Bearer ${llmConfig.apiKey.trim()}`;
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: llmConfig.model,
          messages: msgs,
          tools: OPENAI_AGENT_TOOLS,
          tool_choice: 'auto',
          temperature: 0.3,
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 300)}`);
      }
      const data = await resp.json();
      const msg = data?.choices?.[0]?.message ?? {};
      return {
        content: typeof msg.content === 'string' ? msg.content : '',
        reasoning: typeof msg.reasoning_content === 'string' ? msg.reasoning_content : null,
        toolCalls: Array.isArray(msg.tool_calls)
          ? msg.tool_calls.map(
              (tc: { id?: string; function?: { name?: string; arguments?: string } }) => ({
                id: tc.id || '',
                name: tc.function?.name || '',
                arguments: tc.function?.arguments || '{}',
              })
            )
          : [],
        model: data?.model || llmConfig.model,
      };
    };

    const turnBeforeProject = useProjectStore.getState().project;
    useProjectStore.getState().beginHistoryBatch();
    try {
      for (let round = 0; round < 8; round++) {
        const res = await callOnce(historyPayload);
        if (res.reasoning) finalReasoning = res.reasoning;

        if (!res.toolCalls || res.toolCalls.length === 0) {
          finalReply = res.content || bi('已完成操作。', 'Done.');
          break;
        }

        // 记录模型的工具调用消息
        historyPayload.push({
          role: 'assistant',
          content: res.content || null,
          tool_calls: res.toolCalls.map((tc) => ({
            id: tc.id || `call_${round}_${tc.name}`,
            type: 'function',
            function: { name: tc.name, arguments: tc.arguments || '{}' },
          })),
        });

        const pendingVisionFrames: ReviewFrame[] = [];

        for (const tc of res.toolCalls) {
          setMessages((prev) =>
            prev.map((m) => (m.id === reqId ? { ...m, activeTool: tc.name } : m))
          );
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = JSON.parse(tc.arguments || '{}');
          } catch {
            parsedArgs = {};
          }
          // 确认模式下：变更类工具只登记到待应用卡片，不直接改时间轴；向模型返回标准 tool 响应保持协议完整
          if (confirmEdits && isMutatingAgentTool(tc.name)) {
            const payload = { tool: tc.name, args: parsedArgs };
            stagedEdits.push({
              tool: tc.name,
              args: parsedArgs,
              preview: previewAgentCommandSummary(payload, locale),
            });
            historyPayload.push({
              role: 'tool',
              tool_call_id: tc.id || `call_${round}_${tc.name}`,
              content: JSON.stringify({
                ok: true,
                stagedForUserApproval: true,
                message:
                  'This action is staged for user confirmation and has NOT been applied yet. Summarize the proposed change for the user and do not call this mutating tool again.',
              }),
            });
            continue;
          }

          const execRes = await executeAgentCommandAsync({ tool: tc.name, args: parsedArgs });
          allExecuted.push({ tool: tc.name, ok: execRes.ok, message: execRes.message });

          // 如果 review_frames 抽取到了画面帧，将精简元数据放进 tool 响应，并在本轮结束后附带多模态 image_url 消息
          const rawFrames =
            tc.name === 'review_frames' &&
            execRes.ok &&
            execRes.data &&
            typeof execRes.data === 'object' &&
            Array.isArray((execRes.data as { frames?: unknown }).frames)
              ? ((execRes.data as { frames: ReviewFrame[] }).frames)
              : null;

          if (rawFrames && rawFrames.length > 0) {
            pendingVisionFrames.push(...rawFrames);
            collectedFrames.push(...rawFrames);
            historyPayload.push({
              role: 'tool',
              tool_call_id: tc.id || `call_${round}_${tc.name}`,
              content: JSON.stringify({
                ok: true,
                message: execRes.message,
                data: {
                  frameTimestampsMs: rawFrames.map((f) => f.timeMs),
                  note: 'Frames attached as images in the immediately following user message.',
                },
              }),
            });
          } else {
            historyPayload.push({
              role: 'tool',
              tool_call_id: tc.id || `call_${round}_${tc.name}`,
              content: JSON.stringify(execRes),
            });
          }
        }

        if (pendingVisionFrames.length > 0) {
          historyPayload.push({
            role: 'user',
            content: [
              {
                type: 'text',
                text: `Attached ${pendingVisionFrames.length} extracted review frame(s) at timestamps (ms): ${pendingVisionFrames.map((f) => f.timeMs).join(', ')}. Inspect them to decide whether each pause shows an active demo or redundant silence.`,
              },
              ...pendingVisionFrames.map((f) => ({
                type: 'image_url',
                image_url: { url: f.dataUrl },
              })),
            ],
          });
        }
      }

      if (allExecuted.length > 0) {
        const okCount = allExecuted.filter((a) => a.ok).length;
        showToast(
          okCount > 0 ? 'success' : 'info',
          bi(
            `大模型已执行 ${okCount}/${allExecuted.length} 项时间轴操作`,
            `Model ran ${okCount}/${allExecuted.length} timeline action(s)`
          )
        );
      }
      if (stagedEdits.length > 0) {
        showToast(
          'info',
          bi(
            `大模型提交了 ${stagedEdits.length} 项待确认修改，请预览后点击「应用修改」`,
            `Model proposed ${stagedEdits.length} edit(s) — review and confirm below`
          )
        );
      }

      const turnAfterProject = useProjectStore.getState().project;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === reqId
            ? {
                ...m,
                content: finalReply || bi('已完成全部工具调用。', 'Completed all tool calls.'),
                reasoning: finalReasoning,
                actions: allExecuted.length > 0 ? allExecuted : undefined,
                pendingEdits: stagedEdits.length > 0 ? stagedEdits : undefined,
                beforeProject: turnBeforeProject,
                afterProject: turnAfterProject,
                reviewFrames: collectedFrames.length > 0 ? collectedFrames : undefined,
                activeTool: null,
                streaming: false,
              }
            : m
        )
      );
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === reqId
            ? {
                ...m,
                actions: allExecuted.length > 0 ? allExecuted : undefined,
                pendingEdits: stagedEdits.length > 0 ? stagedEdits : undefined,
                beforeProject: turnBeforeProject,
                afterProject: useProjectStore.getState().project,
                reviewFrames: collectedFrames.length > 0 ? collectedFrames : undefined,
                activeTool: null,
                streaming: false,
                error: String(err),
              }
            : m
        )
      );
    } finally {
      useProjectStore.getState().endHistoryBatch();
      abortControllerRef.current = null;
      setBusy(false);
    }
  };

  /** 一键触发：智能粗剪 / 中英双语字幕（自动激活对应本地 Skill） */
  const handleTriggerWorkflow = (kind: 'speech-cut' | 'bilingual-subtitles') => {
    if (busy) return;
    if (!activeSkills.includes(kind)) {
      setActiveSkills((prev) => [...prev, kind]);
    }

    const displayText =
      kind === 'speech-cut'
        ? bi('一键智能粗剪（去口误重录、填充词与多余气口）', 'Auto Rough-Cut (retakes, fillers & dead pauses)')
        : bi('一键生成/优化中英双语字幕', 'Generate / Polish Bilingual Subtitles (ZH + EN)');

    const promptText =
      kind === 'speech-cut'
        ? bi(
            '请严格按照「口播智能粗剪」Skill 规范对当前时间轴执行自动粗剪：先调用 analyze_speech_edits 获取词级时间戳与气口，如发现超长停顿可按需调用 review_frames 确认是否为有效画面演示，再用 preview_cuts 预检，最后用 cut_time_ranges 一次性原子切除并汇报删减时长与原因。',
            'Follow the Speech Rough-Cut skill strictly: call analyze_speech_edits first, optionally review_frames on long pauses to protect active demos, dry-run with preview_cuts, then apply cut_time_ranges atomically and summarize the edits.'
          )
        : bi(
            '请严格按照「中英双语字幕」Skill 规范为当前时间轴生成中英双语字幕：若已有字幕可先调用 get_subtitles 检查并在不改时间轴前提下用 update_subtitles_text 纠错并补全自然英文副行（secondaryText）；若无字幕或已粗剪过，请调用 analyze_speech_edits 获取词级时间戳并用 set_subtitles_from_words 按语义断句生成精准中英双语字幕。',
            'Follow the Bilingual Subtitles skill strictly: if subtitles already exist, call get_subtitles and polish/translate them with update_subtitles_text; otherwise call analyze_speech_edits and build word-indexed bilingual captions (text + secondaryText) with set_subtitles_from_words.'
          );

    if (mode === 'offline') {
      setMode('local-agent');
      void runLocalAgent(promptText, {
        displayText,
        extraSkills: [kind],
        preAnalyze: kind,
      });
      return;
    }

    if (mode === 'local-agent') {
      void runLocalAgent(promptText, {
        displayText,
        extraSkills: [kind],
        preAnalyze: kind,
      });
    } else {
      void runLlmApi(promptText, {
        displayText,
        extraSkills: [kind],
      });
    }
  };

  /** 应用消息中的待确认 AI 修改（合并为单条撤销记录） */
  const handleApplyPendingEdits = async (msg: ChatMessage) => {
    if (busy || !msg.pendingEdits || msg.pendingEdits.length === 0) return;
    setBusy(true);
    const batchStart = useProjectStore.getState().project;
    useProjectStore.getState().beginHistoryBatch();
    try {
      const executed: ExecutedActionRecord[] = [];
      for (const item of msg.pendingEdits) {
        const r = await executeAgentCommandAsync({ tool: item.tool, args: item.args });
        executed.push({ tool: item.tool, ok: r.ok, message: r.message });
      }
      const after = useProjectStore.getState().project;
      const okCount = executed.filter((e) => e.ok).length;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id
            ? {
                ...m,
                content: `${m.content}\n\n${bi(
                  `✅ 已确认应用 ${okCount}/${executed.length} 项修改`,
                  `✅ Applied ${okCount}/${executed.length} confirmed edits`
                )}`,
                actions: [...(m.actions ?? []), ...executed],
                pendingEdits: undefined,
                // 撤销基准对齐到本次「应用」动作之前，与单条历史记录一一对应
                beforeProject: batchStart,
                afterProject: after,
              }
            : m
        )
      );
      showToast(
        okCount > 0 ? 'success' : 'info',
        bi(`已应用 ${okCount}/${executed.length} 项确认修改`, `Applied ${okCount}/${executed.length} edits`)
      );
    } catch (err) {
      showToast('error', bi(`应用失败：${String(err)}`, `Apply failed: ${String(err)}`));
    } finally {
      useProjectStore.getState().endHistoryBatch();
      setBusy(false);
    }
  };

  /** 忽略消息中的待确认修改 */
  const handleDiscardPendingEdits = (msgId: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, pendingEdits: undefined } : m))
    );
    showToast('info', bi('已忽略未执行的 AI 修改', 'Discarded pending AI edits'));
  };

  /** 一键环境体检：检测本地 CLI 二进制与 --version 响应耗时（带超时保护） */
  const runHealthCheck = async () => {
    if (!inTauri || healthLoading) return;
    setHealthLoading(true);
    setShowHealth(true);
    try {
      const items = await backend.checkAgentHealth();
      setHealthItems(items);
      // 同步刷新上方选择卡片的版本与可用状态
      setAgents((prev) =>
        prev.map((ag) => {
          const h = items.find((x) => x.id === ag.id);
          return h
            ? {
                ...ag,
                found: h.found,
                resolvedPath: h.resolvedPath ?? ag.resolvedPath,
                version: h.version ?? ag.version,
              }
            : ag;
        })
      );
      const readyCount = items.filter((i) => i.ok).length;
      showToast(
        readyCount > 0 ? 'success' : 'info',
        bi(
          `环境体检完成：${readyCount}/${items.length} 个本地 CLI 可直接调用`,
          `Health check complete: ${readyCount}/${items.length} local CLIs ready`
        )
      );
    } catch (err) {
      showToast('error', bi(`环境体检失败：${String(err)}`, `Health check failed: ${String(err)}`));
    } finally {
      setHealthLoading(false);
    }
  };

  /** 模式 3：零延迟离线自然语言规则 */
  const runOfflineCommand = (text: string) => {
    const reqId = `off_${Date.now().toString(36)}`;
    const parsed = parseNaturalLanguageCommand(text);
    const userMsg: ChatMessage = { id: `${reqId}_u`, role: 'user', content: text };

    if (!parsed) {
      setMessages((prev) => [
        ...prev,
        userMsg,
        {
          id: reqId,
          role: 'assistant',
          providerLabel: bi('离线规则', 'Offline'),
          content: bi(
            `暂未识别离线指令「${text}」。你可以切换到「本地智能体」或「大模型 API」进行自由自然语言对话，或试试下方快捷词。`,
            `Unrecognized offline command "${text}". Switch to "Local Agent" or "LLM API" for free-form chat.`
          ),
        },
      ]);
      return;
    }

    const beforeProject = useProjectStore.getState().project;
    const res = executeAgentCommand(parsed);
    const afterProject = useProjectStore.getState().project;
    showToast(res.ok ? 'success' : 'info', res.message);
    setMessages((prev) => [
      ...prev,
      userMsg,
      {
        id: reqId,
        role: 'assistant',
        providerLabel: bi('离线规则', 'Offline'),
        content: res.message,
        actions: [{ tool: parsed.tool, ok: res.ok, message: res.message }],
        beforeProject,
        afterProject,
      },
    ]);
  };

  const handleSend = (overrideText?: string) => {
    const raw = (overrideText ?? input).trim();
    if (!raw || busy) return;
    setInput('');
    if (mode === 'local-agent') {
      void runLocalAgent(raw);
    } else if (mode === 'llm-api') {
      void runLlmApi(raw);
    } else {
      runOfflineCommand(raw);
    }
  };

  const quickChips = locale === 'zh' ? QUICK_PROMPTS_ZH[mode] : QUICK_PROMPTS_EN[mode];
  const currentConvId = conversationIds[selectedAgentId];

  return (
    <aside
      aria-label={bi('AI 剪辑助手', 'AI Editing Assistant')}
      className="fixed top-11 right-0 bottom-0 z-40 w-[430px] max-w-[94vw] bg-[#161618] border-l border-[#252529] shadow-2xl flex flex-col"
    >
      {/* 顶栏 */}
      <div className="px-3.5 py-2.5 border-b border-[#252529] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-md bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center shrink-0">
            <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-zinc-100 leading-tight flex items-center gap-1.5">
              <span>{bi('AI 剪辑助手', 'AI Assistant')}</span>
              <kbd className="text-[9px] font-mono px-1 py-0.5 rounded bg-[#222226] border border-[#323238] text-zinc-400">
                Ctrl+K
              </kbd>
            </div>
            <div className="text-[10px] text-zinc-500 truncate">
              {bi('边聊边剪 · 所有修改支持 Ctrl+Z 撤销', 'Chat & edit live · Undoable with Ctrl+Z')}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleClearChat}
              className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] transition"
              title={bi('清空当前对话', 'Clear conversation')}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] transition"
            title={bi('关闭面板 (Esc)', 'Close panel (Esc)')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 模式切换：本地智能体 / 大模型 API / 离线指令 */}
      <div className="px-3 py-2 border-b border-[#252529] bg-[#131316] shrink-0">
        <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[#111113] border border-[#252529]">
          {(
            [
              { id: 'local-agent', icon: Terminal, zh: '本地智能体', en: 'Local Agent' },
              { id: 'llm-api', icon: Cpu, zh: '大模型 API', en: 'LLM API' },
              { id: 'offline', icon: PlugZap, zh: '离线 / MCP', en: 'Offline / MCP' },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMode(tab.id)}
                className={`px-2 py-1.5 rounded-md text-[11px] font-medium flex items-center justify-center gap-1.5 transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-[#222226]'
                }`}
              >
                <Icon className="w-3 h-3 shrink-0" />
                <span>{bi(tab.zh, tab.en)}</span>
              </button>
            );
          })}
        </div>

        {/* 本地智能体选择区 */}
        {mode === 'local-agent' && (
          <div className="mt-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-medium text-zinc-400">
                {bi('选择本机已安装的官方 CLI', 'Choose installed official CLI')}
              </span>
              <div className="flex items-center gap-1.5">
                {currentConvId && (
                  <button
                    type="button"
                    onClick={() =>
                      setConversationIds((prev) => {
                        const copy = { ...prev };
                        delete copy[selectedAgentId];
                        return copy;
                      })
                    }
                    className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 flex items-center gap-1 transition"
                    title={bi('当前正在续接多轮会话，点击重置开启新会话', 'Active multi-turn session, click to start fresh')}
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    {bi('新会话', 'Reset')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={refreshLocalAgents}
                  disabled={detecting || !inTauri}
                  className="px-1.5 py-0.5 rounded text-[10px] text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 disabled:opacity-40 transition"
                  title={bi('重新扫描本机 CLI', 'Rescan local CLIs')}
                >
                  <RefreshCw className={`w-2.5 h-2.5 ${detecting ? 'animate-spin' : ''}`} />
                  {bi('检测', 'Scan')}
                </button>
                <button
                  type="button"
                  onClick={runHealthCheck}
                  disabled={healthLoading || !inTauri}
                  className="px-1.5 py-0.5 rounded text-[10px] text-indigo-300 hover:text-white bg-indigo-500/10 hover:bg-indigo-500/25 border border-indigo-500/25 flex items-center gap-1 disabled:opacity-40 transition"
                  title={bi('体检本地 CLI 是否可用及响应延迟，并给出安装/登录指引', 'Check local CLI health, latency and setup guidance')}
                >
                  {healthLoading ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <Activity className="w-2.5 h-2.5" />}
                  {bi('体检', 'Health')}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {agents.map((ag) => {
                const active = ag.id === selectedAgentId;
                return (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => setSelectedAgentId(ag.id)}
                    title={ag.resolvedPath || bi('未在 PATH 检测到，可在下方自定义路径', 'Not found in PATH, set custom path below')}
                    className={`px-2.5 py-1.5 rounded-lg border text-left transition ${
                      active
                        ? 'bg-indigo-500/15 border-indigo-500/50 text-zinc-100'
                        : 'bg-[#1c1c20] border-[#2c2c32] text-zinc-300 hover:bg-[#222226]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[11px] font-medium truncate">{ag.name}</span>
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          ag.found ? 'bg-emerald-500' : 'bg-zinc-600'
                        }`}
                      />
                    </div>
                    <div className="text-[10px] text-zinc-500 truncate mt-0.5 font-mono">
                      {ag.found
                        ? ag.version || ag.command
                        : bi(`未检测到 ${ag.command}`, `${ag.command} not found`)}
                    </div>
                  </button>
                );
              })}
            </div>

            {showHealth && (
              <div className="p-2.5 rounded-lg bg-[#15151a] border border-[#2b2b36] space-y-1.5 max-h-52 overflow-y-auto">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="font-semibold text-zinc-300">
                    {bi('本地 CLI 环境自检（不读取账号凭证）', 'Local CLI Health (no credentials read)')}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowHealth(false)}
                    className="text-zinc-500 hover:text-zinc-200"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
                {healthLoading && !healthItems ? (
                  <div className="flex items-center gap-1.5 text-[10px] text-zinc-400 py-1">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>{bi('正在逐个检测 --version（单项最长 5 秒）...', 'Probing --version (up to 5s each)...')}</span>
                  </div>
                ) : (
                  (healthItems ?? []).map((h) => (
                    <div key={h.id} className="py-1 border-t border-[#23232c] first:border-t-0 space-y-0.5">
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="font-medium text-zinc-200 flex items-center gap-1.5">
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${h.ok ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                          {h.name}
                        </span>
                        <span className="font-mono text-[9px] text-zinc-500">
                          {h.version || h.command} · {h.probeMs}ms
                        </span>
                      </div>
                      <div className={`text-[10px] ${h.ok ? 'text-emerald-300/90' : 'text-amber-200/90'}`}>
                        {bi(h.statusZh, h.statusEn)}
                      </div>
                      {!h.ok && (
                        <div className="text-[10px] text-zinc-400 space-y-0.5 pt-0.5">
                          <div>{bi(h.loginHintZh, h.loginHintEn)}</div>
                          <div className="flex items-center justify-between gap-1.5">
                            <code className="font-mono text-[9px] text-zinc-300 bg-[#0f0f12] px-1 py-0.5 rounded break-all">
                              {h.installCmd}
                            </code>
                            {h.installCmd.startsWith('npm') && (
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard?.writeText(h.installCmd).catch(() => {});
                                  showToast('info', bi('安装命令已复制', 'Install command copied'));
                                }}
                                className="px-1.5 py-0.5 rounded bg-[#24242c] text-[9px] text-zinc-300 hover:text-white shrink-0 flex items-center gap-0.5"
                              >
                                <Copy className="w-2.5 h-2.5" />
                                {bi('复制', 'Copy')}
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-500">
              <span className="flex items-center gap-1 truncate">
                <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
                <span className="truncate">
                  {bi('仅调用本机原版 CLI · 不读取任何账号凭证', 'Official CLI only · Never reads OAuth tokens')}
                </span>
              </span>
              <button
                type="button"
                onClick={() => setShowAgentAdvanced((v) => !v)}
                className="text-zinc-400 hover:text-zinc-100 flex items-center gap-0.5 shrink-0"
              >
                {showAgentAdvanced ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                <span>{bi('高级', 'Options')}</span>
              </button>
            </div>

            {showAgentAdvanced && (
              <div className="p-2 rounded-lg bg-[#1c1c20] border border-[#2c2c32] space-y-1.5">
                <div className="text-[10px] text-zinc-400">
                  {bi(selectedAgent?.noteZh || '', selectedAgent?.noteEn || '')}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    value={agentModel}
                    onChange={(e) => setAgentModel(e.target.value)}
                    placeholder={bi('可选：指定模型 slug', 'Optional model slug')}
                    className="px-2 py-1 rounded bg-[#111113] border border-[#2c2c32] text-[11px] text-zinc-200 placeholder:text-zinc-500 outline-none focus:border-indigo-500"
                  />
                  <input
                    value={agentCustomPath}
                    onChange={(e) => setAgentCustomPath(e.target.value)}
                    placeholder={bi('可选：自定义 CLI 路径', 'Optional CLI path')}
                    className="px-2 py-1 rounded bg-[#111113] border border-[#2c2c32] text-[11px] text-zinc-200 placeholder:text-zinc-500 outline-none focus:border-indigo-500"
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* 大模型 API 配置区 */}
        {mode === 'llm-api' && (
          <div className="mt-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1">
                {(Object.keys(LLM_PRESETS) as LlmPresetId[]).map((pid) => {
                  const active = llmConfig.preset === pid;
                  return (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => handleSelectPreset(pid)}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-medium border transition ${
                        active
                          ? 'bg-indigo-500/15 border-indigo-500/50 text-indigo-300'
                          : 'bg-[#1c1c20] border-[#2c2c32] text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      {LLM_PRESETS[pid].label}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setShowLlmConfig((v) => !v)}
                className="text-[10px] text-zinc-400 hover:text-zinc-100 flex items-center gap-0.5 shrink-0"
              >
                {showLlmConfig ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                <span>{bi('配置', 'Config')}</span>
              </button>
            </div>

            {showLlmConfig && (
              <div className="p-2.5 rounded-lg bg-[#1c1c20] border border-[#2c2c32] space-y-1.5">
                <input
                  value={llmConfig.baseUrl}
                  onChange={(e) => setLlmConfig((c) => ({ ...c, baseUrl: e.target.value }))}
                  placeholder="Base URL (e.g. https://api.deepseek.com/v1)"
                  className="w-full px-2 py-1 rounded bg-[#111113] border border-[#2c2c32] text-[11px] font-mono text-zinc-200 placeholder:text-zinc-500 outline-none focus:border-indigo-500"
                />
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    value={llmConfig.model}
                    onChange={(e) => setLlmConfig((c) => ({ ...c, model: e.target.value }))}
                    placeholder={bi('模型名（如 deepseek-chat）', 'Model name')}
                    className="px-2 py-1 rounded bg-[#111113] border border-[#2c2c32] text-[11px] font-mono text-zinc-200 placeholder:text-zinc-500 outline-none focus:border-indigo-500"
                  />
                  <div className="relative">
                    <input
                      type={showApiKey ? 'text' : 'password'}
                      value={llmConfig.apiKey}
                      onChange={(e) => setLlmConfig((c) => ({ ...c, apiKey: e.target.value }))}
                      placeholder={
                        LLM_PRESETS[llmConfig.preset].requiresKey
                          ? 'API Key (sk-...)'
                          : bi('Ollama 无需 Key', 'Optional for Ollama')
                      }
                      className="w-full pl-2 pr-7 py-1 rounded bg-[#111113] border border-[#2c2c32] text-[11px] font-mono text-zinc-200 placeholder:text-zinc-500 outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((v) => !v)}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                    >
                      {showApiKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    </button>
                  </div>
                </div>
                <div className="text-[10px] text-zinc-500">
                  {bi(
                    '仅保存在本机浏览器缓存中，通过 OpenAI 兼容接口 + 原生工具调用直接操控时间轴。',
                    'Stored locally only. Uses OpenAI-compatible Function Calling to edit timeline.'
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 离线指令 + 本地 MCP 桥接控制 + 本地 Skill 导出 */}
        {mode === 'offline' && (
          <div className="mt-2.5 space-y-1.5">
            <div className="p-2 rounded-lg bg-[#1c1c20] border border-[#2c2c32] flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5 min-w-0 text-zinc-300">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    bridge?.running ? 'bg-emerald-500' : 'bg-zinc-600'
                  }`}
                />
                <span className="truncate font-mono text-[10px]">
                  {bridge?.running
                    ? bi(`MCP 桥接运行中 (${bridge.endpoint})`, `MCP active (${bridge.endpoint})`)
                    : bi('本地 MCP 桥接（127.0.0.1:47321）', 'Local MCP bridge (127.0.0.1:47321)')}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={handleCopyMcpSnippet}
                  className="px-2 py-0.5 rounded bg-[#222226] hover:border-indigo-500/50 border border-[#323238] text-[10px] text-zinc-300 flex items-center gap-1 transition"
                  title={bi('复制外部工具 MCP 配置 JSON', 'Copy MCP server JSON config')}
                >
                  {copiedMcp ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{bi('配置', 'JSON')}</span>
                </button>
                <button
                  type="button"
                  disabled={togglingBridge || !inTauri}
                  onClick={handleToggleBridge}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium transition disabled:opacity-40 ${
                    bridge?.running
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35 hover:bg-emerald-500/30'
                      : 'bg-[#222226] text-zinc-300 border border-[#323238] hover:border-indigo-500/50'
                  }`}
                >
                  {bridge?.running ? bi('停止', 'Stop') : bi('启动', 'Start')}
                </button>
              </div>
            </div>

            <div className="p-2 rounded-lg bg-[#1c1c20] border border-[#2c2c32] flex items-center justify-between gap-2 text-[10px]">
              <div className="flex items-center gap-1.5 min-w-0 text-zinc-400">
                <BookOpen className="w-3 h-3 text-indigo-400 shrink-0" />
                <span className="truncate">
                  {exportedSkillsDir
                    ? bi(`已导出 Skill：${exportedSkillsDir}`, `Exported: ${exportedSkillsDir}`)
                    : bi('内置 Skill：口播粗剪 · 中英双语字幕（支持 MCP get_skill）', 'Built-in Skills: speech-cut · bilingual-subtitles (MCP get_skill)')}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {exportedSkillsDir && inTauri && (
                  <button
                    type="button"
                    onClick={() => backend.revealPath(exportedSkillsDir).catch(() => {})}
                    className="px-1.5 py-0.5 rounded bg-[#222226] hover:border-indigo-500/50 border border-[#323238] text-zinc-300 transition"
                  >
                    {bi('打开', 'Open')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={exportingSkills || !inTauri}
                  onClick={handleExportSkills}
                  className="px-2 py-0.5 rounded bg-[#222226] hover:border-indigo-500/50 border border-[#323238] text-zinc-300 flex items-center gap-1 disabled:opacity-40 transition"
                  title={bi('将内置 Skill Markdown 释放到本机目录供外部 Agent 读取', 'Export built-in Skill .md files to local app data folder')}
                >
                  <FolderOutput className="w-3 h-3" />
                  <span>{bi('导出 Skill', 'Export Skills')}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 一键 AI 工作流 + 本地内置 Skill 开关（本地智能体 & 大模型 API 模式常驻可见） */}
        {mode !== 'offline' && (
          <div className="mt-2.5 pt-2 border-t border-[#252529] space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleTriggerWorkflow('speech-cut')}
                className="px-2.5 py-1.5 rounded-lg bg-[#1c1c20] hover:bg-[#222226] border border-[#2c2c32] text-left flex items-center gap-1.5 disabled:opacity-40 transition"
                title={bi('自动分析口播词表与气口，去口误重录、填充词与多余静音（支持抽帧核验与一键撤销）', 'Auto-analyze words & pauses, cut retakes/fillers/silence atomically (undoable)')}
              >
                <Scissors className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-zinc-200 truncate">
                    {bi('一键智能粗剪', 'Auto Rough-Cut')}
                  </div>
                  <div className="text-[9px] text-zinc-500 truncate">
                    {bi('去口误 · 气口 · 抽帧核验', 'Retakes · Pauses · Frames')}
                  </div>
                </div>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleTriggerWorkflow('bilingual-subtitles')}
                className="px-2.5 py-1.5 rounded-lg bg-[#1c1c20] hover:bg-[#222226] border border-[#2c2c32] text-left flex items-center gap-1.5 disabled:opacity-40 transition"
                title={bi('按词级时间戳精准断句、错字修正并生成中英双语字幕（支持双行预览与硬字幕导出）', 'Word-indexed timing, typo polish & bilingual ZH+EN captions')}
              >
                <Languages className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-zinc-200 truncate">
                    {bi('一键双语字幕', 'Bilingual Subtitles')}
                  </div>
                  <div className="text-[9px] text-zinc-500 truncate">
                    {bi('词级对齐 · 纠错 · 中英双行', 'Word Sync · Polish · ZH+EN')}
                  </div>
                </div>
              </button>
            </div>

            <div className="flex items-center justify-between gap-1.5 flex-wrap">
              <span className="text-[10px] text-zinc-500 flex items-center gap-1">
                <BookOpen className="w-3 h-3 text-indigo-400" />
                <span>{bi('内置 Skill：', 'Skills:')}</span>
              </span>
              <div className="flex items-center gap-1 flex-wrap">
                {AI_SKILL_LIST.map((sk) => {
                  const enabled = activeSkills.includes(sk.id);
                  return (
                    <button
                      key={sk.id}
                      type="button"
                      onClick={() => toggleSkill(sk.id)}
                      title={bi(sk.summaryZh, sk.summaryEn)}
                      className={`px-2 py-0.5 rounded-full text-[10px] border transition ${
                        enabled
                          ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-300'
                          : 'bg-[#1c1c20] border-[#2c2c32] text-zinc-500 hover:text-zinc-200'
                      }`}
                    >
                      {enabled ? '✓ ' : '+ '}
                      {bi(sk.nameZh, sk.nameEn)}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 对话消息流 */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 min-h-0">
        {messages.length === 0 ? (
          <div className="py-5 space-y-3">
            <div className="text-center space-y-1">
              <div className="w-10 h-10 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center mx-auto">
                <Bot className="w-5 h-5 text-indigo-400" />
              </div>
              <div className="text-xs font-semibold text-zinc-100">
                {mode === 'local-agent'
                  ? bi(`已就绪：${selectedAgent?.name ?? '本地智能体'}`, `Ready: ${selectedAgent?.name ?? 'Local Agent'}`)
                  : mode === 'llm-api'
                    ? bi(`大模型对话：${LLM_PRESETS[llmConfig.preset].label}`, `LLM Chat: ${LLM_PRESETS[llmConfig.preset].label}`)
                    : bi('离线快捷指令模式', 'Offline Instant Commands')}
              </div>
              <div className="text-[11px] text-zinc-500 px-3">
                {bi(
                  '点击上方「一键智能粗剪 / 双语字幕」，或直接用自然语言指挥 AI 切分、聚焦、加字幕、打标记与切换画幅。',
                  'Use Auto Rough-Cut / Bilingual Subtitles above, or chat naturally to cut, zoom, caption, mark, and reframe.'
                )}
              </div>
            </div>

            <div className="space-y-1.5 pt-1">
              <div className="text-[10px] font-medium text-zinc-500 px-0.5">
                {bi('试试这样问：', 'Try asking:')}
              </div>
              {quickChips.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => handleSend(chip)}
                  className="w-full text-left px-3 py-2 rounded-lg bg-[#1c1c20] hover:bg-[#222226] border border-[#2c2c32] text-[11px] text-zinc-300 transition flex items-center justify-between gap-2"
                >
                  <span className="truncate">{chip}</span>
                  <Send className="w-3 h-3 text-zinc-500 shrink-0" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              {msg.role === 'user' ? (
                <div className="max-w-[88%] rounded-xl rounded-tr-xs px-3 py-2 bg-indigo-600 text-white text-xs leading-relaxed whitespace-pre-wrap break-words shadow-xs">
                  {msg.content}
                </div>
              ) : (
                <div className="max-w-[94%] w-full rounded-xl rounded-tl-xs px-3 py-2.5 bg-[#1c1c20] border border-[#2c2c32] text-xs text-zinc-200 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-500">
                    <span className="flex items-center gap-1 font-medium">
                      <Bot className="w-3 h-3 text-indigo-400" />
                      {msg.providerLabel || 'AI'}
                    </span>
                    {msg.streaming && (
                      <span className="flex items-center gap-1 text-indigo-400">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        {msg.activeTool
                          ? bi(`调用 ${msg.activeTool}…`, `Calling ${msg.activeTool}…`)
                          : bi('思考中…', 'Thinking…')}
                      </span>
                    )}
                  </div>

                  {msg.reasoning && (
                    <details className="text-[11px] text-zinc-400 bg-[#111113] border border-[#252529] rounded-md px-2 py-1.5">
                      <summary className="cursor-pointer select-none font-medium text-zinc-500">
                        {bi('查看思考过程', 'Reasoning')}
                      </summary>
                      <div className="mt-1 whitespace-pre-wrap leading-relaxed">{msg.reasoning}</div>
                    </details>
                  )}

                  {msg.content && (
                    <div className="whitespace-pre-wrap break-words leading-relaxed">
                      {msg.content}
                    </div>
                  )}

                  {msg.reviewFrames && msg.reviewFrames.length > 0 && (
                    <div className="pt-1 border-t border-[#252529] space-y-1">
                      <div className="text-[10px] font-medium text-zinc-500">
                        {bi(
                          `AI 已抽帧审阅 ${msg.reviewFrames.length} 个画面点`,
                          `AI visually reviewed ${msg.reviewFrames.length} frame(s)`
                        )}
                      </div>
                      <div className="grid grid-cols-3 gap-1">
                        {msg.reviewFrames.slice(0, 6).map((fr, i) => (
                          <div
                            key={i}
                            className="relative rounded overflow-hidden border border-[#2c2c32] bg-[#111113]"
                          >
                            <img
                              src={fr.dataUrl}
                              alt={`Frame ${(fr.timeMs / 1000).toFixed(1)}s`}
                              className="w-full h-14 object-cover"
                            />
                            <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-black/75 text-[9px] font-mono text-white">
                              {(fr.timeMs / 1000).toFixed(1)}s
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {msg.pendingEdits && msg.pendingEdits.length > 0 && (
                    <div className="p-2.5 rounded-lg bg-indigo-500/10 border border-indigo-500/35 space-y-2">
                      <div className="flex items-center justify-between text-[11px] font-medium text-indigo-200">
                        <span className="flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          {bi(
                            `待确认的 AI 修改（${msg.pendingEdits.length} 项，尚未应用到时间轴）`,
                            `Pending AI edits (${msg.pendingEdits.length}, not applied yet)`
                          )}
                        </span>
                      </div>
                      <ul className="space-y-1 text-[10px] text-zinc-300">
                        {msg.pendingEdits.map((pe, idx) => (
                          <li key={idx} className="flex flex-col gap-0.5 bg-[#12131a]/70 rounded px-2 py-1">
                            <span className="font-mono text-[9px] text-indigo-300">{pe.tool}</span>
                            <span className="text-zinc-200 break-words">{pe.preview}</span>
                          </li>
                        ))}
                      </ul>
                      <div className="flex items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleApplyPendingEdits(msg)}
                          className="px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-white text-[10px] font-semibold flex items-center gap-1 transition"
                        >
                          {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                          {bi('应用修改', 'Apply Edits')}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleDiscardPendingEdits(msg.id)}
                          className="px-2.5 py-1 rounded-md bg-[#222228] hover:bg-[#2c2c34] disabled:opacity-50 text-zinc-300 text-[10px] transition"
                        >
                          {bi('忽略', 'Dismiss')}
                        </button>
                      </div>
                    </div>
                  )}

                  {msg.actions && msg.actions.length > 0 && (
                    <div className="pt-1 border-t border-[#252529] space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-medium text-zinc-500 flex items-center gap-1">
                          <Wrench className="w-3 h-3" />
                          {bi('已执行时间轴操作', 'Timeline actions executed')}
                        </span>
                        {msg.beforeProject &&
                          msg.afterProject &&
                          msg.beforeProject !== msg.afterProject && (
                            <button
                              type="button"
                              onClick={() => {
                                const snap = msg.beforeProject!;
                                // 若 AI 修改后未再做过任何编辑：直接标准单步撤销（本轮已合并为一条历史，栈一致性最好）
                                if (useProjectStore.getState().project === msg.afterProject) {
                                  undo();
                                  showToast(
                                    'info',
                                    bi('已撤销本轮 AI 修改（可 Ctrl+Y 重做）', 'Undid this AI turn (Ctrl+Y to redo)')
                                  );
                                  return;
                                }
                                // 若用户随后又手动改过工程：明确确认后再回退到本轮前快照
                                if (
                                  window.confirm(
                                    bi(
                                      '本次 AI 执行后你又做了其他修改，撤销本轮 AI 修改会一并回退后续修改（可按 Ctrl+Y 恢复），是否继续？',
                                      'You made further edits after this AI turn. Undoing it will also revert those later edits (Ctrl+Y to redo). Continue?'
                                    )
                                  )
                                ) {
                                  restoreProjectSnapshot(snap);
                                  showToast(
                                    'info',
                                    bi('已回退至本轮 AI 修改前的状态', 'Restored project to before this AI turn')
                                  );
                                }
                              }}
                              className="text-[10px] text-zinc-400 hover:text-zinc-100 flex items-center gap-0.5"
                            >
                              <Undo2 className="w-2.5 h-2.5" />
                              {bi('撤销本轮', 'Undo turn')}
                            </button>
                          )}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {msg.actions.map((act, idx) => (
                          <span
                            key={idx}
                            title={act.message}
                            className={`px-2 py-0.5 rounded-full text-[10px] border ${
                              act.ok
                                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                                : 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                            }`}
                          >
                            {act.ok ? '✓' : '!'} {act.tool}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {msg.actionWarnings && msg.actionWarnings.length > 0 && (
                    <div className="p-2.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-medium">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {bi(
                            `${msg.actionWarnings.length} 段指令格式异常未执行`,
                            `${msg.actionWarnings.length} malformed action block(s) skipped`
                          )}
                        </span>
                      </div>
                      <ul className="list-disc pl-4 space-y-0.5 text-[10px] text-amber-200/85 break-all">
                        {msg.actionWarnings.slice(0, 3).map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const blocks = msg.failedBlocks?.length ? msg.failedBlocks : msg.actionWarnings || [];
                          const repairPrompt =
                            '刚才你输出的以下 louisflow-actions 代码块因 JSON 格式错误或缺少合法 tool 字段未能执行：\n' +
                            blocks.map((b, i) => `#${i + 1}:\n${b}`).join('\n\n') +
                            '\n请修正为合法 JSON 数组（每个元素形如 {"tool":"工具名","args":{...}}），仅重新输出这些未执行动作的修正代码块，不要重复已成功执行的其他操作。';
                          void handleSend(repairPrompt);
                        }}
                        className="mt-1 px-2 py-1 rounded bg-amber-400 text-[#09090b] text-[10px] font-semibold hover:bg-amber-300 disabled:opacity-50"
                      >
                        {bi('让 AI 修复重试', 'Ask AI to Fix & Retry')}
                      </button>
                    </div>
                  )}

                  {msg.error && (
                    <div className="px-2.5 py-1.5 rounded-md bg-rose-500/15 border border-rose-500/30 text-[11px] text-rose-300 whitespace-pre-wrap break-words">
                      {msg.error}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* 底部输入框 */}
      <div className="p-3 border-t border-[#252529] bg-[#131316] shrink-0 space-y-2">
        {mode !== 'offline' && (
          <label
            className="flex items-center justify-between gap-2 text-[10px] text-zinc-400 cursor-pointer select-none px-0.5"
            title={bi('开启后，AI 提出的剪切、改字幕等修改会先展示预览卡片，由你点击「应用修改」后才会落到时间轴', 'When enabled, AI cuts and subtitle edits show a preview card and only apply after you confirm')}
          >
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="w-3 h-3 text-indigo-400" />
              {bi('修改前先预览确认（安全模式）', 'Preview & confirm before applying edits (Safe mode)')}
            </span>
            <input
              type="checkbox"
              checked={confirmEdits}
              onChange={(e) => setConfirmEdits(e.target.checked)}
              className="rounded accent-indigo-500 w-3 h-3"
            />
          </label>
        )}
        <div className="rounded-xl bg-[#111113] border border-[#2c2c32] focus-within:border-indigo-500 transition flex items-end gap-1.5 p-2">
          <textarea
            autoFocus
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              } else if (e.key === 'Escape') {
                onClose();
              }
            }}
            placeholder={
              mode === 'local-agent'
                ? bi(
                    `向 ${selectedAgent?.name ?? '本地智能体'} 发送剪辑需求…（Enter 发送，Shift+Enter 换行）`,
                    `Ask ${selectedAgent?.name ?? 'Local Agent'} to edit… (Enter to send)`
                  )
                : mode === 'llm-api'
                  ? bi(
                      `向 ${llmConfig.model} 发送剪辑需求…（自动调用时间轴工具）`,
                      `Chat with ${llmConfig.model}… (auto-calls timeline tools)`
                    )
                  : bi('输入离线快捷指令，如「智能聚焦」「竖屏 9:16」…', 'Type an offline command, e.g. "auto zoom", "9:16"...')
            }
            className="flex-1 bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 outline-none resize-none max-h-28 leading-relaxed"
          />
          {busy ? (
            <button
              type="button"
              onClick={handleStop}
              className="p-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white shrink-0 transition"
              title={bi('停止生成', 'Stop generation')}
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleSend()}
              disabled={!input.trim()}
              className="p-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white shrink-0 transition"
              title={bi('发送 (Enter)', 'Send (Enter)')}
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
