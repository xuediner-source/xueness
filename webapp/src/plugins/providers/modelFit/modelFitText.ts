import { getLocale, t, tf } from "../../../i18n";
import type { FitNote, FitRetentionBasis, FitSpeed, FitStatus } from "./modelFitApi";

/** Byte counts in GiB (MiB below 1 GiB), the unit video memory is sold in. */
export function fitBytes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const gib = value / 1024 ** 3;
  if (gib >= 100) return `${gib.toFixed(0)} GiB`;
  if (gib >= 1) return `${gib.toFixed(1)} GiB`;
  return `${Math.round(value / 1024 ** 2)} MiB`;
}

export function fitTokens(n: number | null | undefined): string {
  if (!n) return "—";
  return n >= 1024 && n % 1024 === 0 ? `${n / 1024}K` : String(n);
}

/** Names in a row, with the separator of the interface language. */
export function listText(items: readonly string[]): string { return items.join(getLocale() === "en" ? ", " : "、"); }

const BYTES = new Set(["need", "have", "pool", "free", "bytes"]);

/** code → Chinese template ({0}, {1} … filled from the named params in order) and its param names. */
const MESSAGES: Record<string, [string, string[]]> = {
  // model profile
  no_layer_count: ["文件里没有层数，无法估算显存。", []],
  recurrent_no_kv: ["{0} 是循环结构，没有 KV 缓存，只有固定状态。", ["arch"]],
  hybrid_kv_unknown: ["{0} 是混合结构，哪些层有 KV 不明确，按全部层计算（偏保守）。", ["arch"]],
  mla_latent: ["MLA 注意力：KV 按压缩后的潜向量计算。", []],
  swa_no_pattern: ["有滑动窗口（{0}），但不知道哪些层滑动，按全部层全长计算（偏保守）。", ["window"]],
  no_state_sizes: ["缺少循环状态尺寸，固定状态未计入。", []],
  shards_scaled: ["只读了 {0}/{1} 个分片的张量表，其余按大小比例推算。", ["read", "total"]],
  shape_from_config: ["结构来自 config.json，权重分布按参数比例推算。", []],
  pack_structure_unknown: ["{0} 包的结构不公开，只知道文件大小，无法估算显存。", ["container"]],
  variant_scaled: ["这个量化沿用 {0} 的结构，按文件大小缩放。", ["from"]],
  no_weights_found: ["仓库里没有找到可识别的权重文件。", []],
  // hardware
  probe_failed: ["硬件探测失败（{0}），可改用预设或手填。", ["what"]],
  apple_pool_default: ["GPU 可用的统一内存按系统默认比例估算。", []],
  no_gpu_found: ["没有找到独立显卡。", []],
  nvidia_cc_unknown: ["读不到 NVIDIA 算力版本，按显卡名称推断。", []],
  very_low_ram: ["内存很少，大多数模型都会很吃紧。", []],
  // compatibility
  not_chat_model: ["这不是对话模型（{0}），推理引擎判定不适用。", ["kind"]],
  gguf_experimental: ["这个引擎读 GGUF 属于实验功能。", []],
  mlx_needs_mac: ["MLX 格式只能在 macOS 上运行。", []],
  prequantised_no_gguf: ["已用 {0} 量化，无法再转换成 GGUF。", ["method"]],
  no_gguf_arch: ["llama.cpp 不认识这个架构（{0}），无法转换。", ["type"]],
  convert_needed: ["需要先把 {0} 转换成 {1}。", ["from", "to"]],
  format_unsupported: ["{1} 读不了 {0} 格式。", ["container", "engine"]],
  quant_needs_engine: ["{0} 量化只有 {1} 能读。", ["quant", "engines"]],
  unknown_quant_types: ["含有未知的量化类型（{0}），需要较新的引擎版本。", ["types"]],
  quant_min_build: ["{0} 需要 llama.cpp {1} 或更新版本，旧版会静默输出乱码。", ["quant", "build"]],
  quant_method_unsupported: ["{1} 不支持 {0} 量化。", ["method", "engine"]],
  scope_prism_mlx: ["PrismML MLX 只用于 1-bit / 2-bit 的 Bonsai 模型。", []],
  mlx_low_bit_fork: ["1-bit MLX 模型可能需要 PrismML 分支。", []],
  catalog_only: ["{0} 只运行它自己目录里的模型，这里只按内存粗算。", ["engine"]],
  family_not_listed: ["{1} 的支持列表里没有 {0} 这个模型族。", ["arch", "engine"]],
  needs_wsl2: ["Windows 上要通过 WSL2 运行。", []],
  os_unsupported: ["{1} 不支持 {0} 系统。", ["os", "engine"]],
  driver_cuda13: ["驱动 {0} 低于 580，跑不了 CUDA 13 的包。", ["driver"]],
  strata_cuda12_package: ["驱动低于 580，要用 Strata 的 CUDA 12 包。", []],
  fp8_needs_cc: ["FP8 需要算力 8.0 以上（当前 {0}）。", ["cc"]],
  fp8_weight_only: ["算力 {0} 没有 FP8 计算单元，只能按权重量化运行，较慢。", ["cc"]],
  fp4_needs_blackwell: ["FP4（NVFP4）需要 Blackwell 显卡（当前算力 {0}）。", ["cc"]],
  mxfp4_needs_cc: ["MXFP4 需要算力 8.0 以上（当前 {0}）。", ["cc"]],
  slow_quant_kernels: ["算力 {0} 用不了 Marlin 内核，AWQ/GPTQ 会较慢。", ["cc"]],
  bf16_as_fp16: ["算力 {0} 不支持 BF16，会按 FP16 运行，少数模型可能溢出。", ["cc"]],
  arch_not_in_pinned: ["{0} 不在核对过的 llama.cpp 架构表里，需要较新版本。", ["arch"]],
  engine_maintenance: ["这个引擎只维护、不再更新。", []],
  engine_preview: ["这个引擎还是预览版，资料可能变化。", []],
  accel_experimental: ["{0} 在这个引擎上属于实验支持。", ["gpu"]],
  cc_unknown: ["不知道显卡算力，引擎要求至少 {0}。", ["min"]],
  cc_too_low: ["{0} 算力 {1}，低于引擎要求的 {2}。", ["gpu", "cc", "min"]],
  cc_too_low_cpu_fallback: ["{0} 算力 {1} 低于要求的 {2}，只能用 CPU。", ["gpu", "cc", "min"]],
  accel_unsupported: ["{1} 不支持 {0}。", ["gpu", "engine"]],
  accel_unsupported_cpu_fallback: ["{1} 不支持 {0}，只能用 CPU。", ["gpu", "engine"]],
  needs_gpu: ["{0} 需要受支持的显卡。", ["engine"]],
  // memory
  vram_short: ["显存不够：需要 {0}，可用 {1}。", ["need", "have"]],
  ram_short: ["内存不够：需要 {0}，可用 {1}。", ["need", "have"]],
  estimated_from_source: ["按转换前的文件估算，转换后的大小可能不同。", []],
  mmproj_included: ["已计入视觉投影器（约 {0}）；只用文字时不加载它可省下这部分（llama-server 用 --no-mmproj）。", ["bytes"]],
  ram_unknown: ["不知道内存大小，没有检查内存。", []],
  ram_tight: ["内存很紧：超出建议余量，但没超过物理内存的 95%。", []],
  overhead_calibrated: ["固定开销用的是实测系数。", []],
  overhead_default: ["固定开销用的是默认值，没有实测。", []],
  raise_wired_limit: ["超出 GPU 默认可用的统一内存，可调高 iogpu.wired_limit_mb，否则会很慢。", []],
  shared_memory_limit: ["超出核显可用的共享内存，会很慢。", []],
  kv_in_ram: ["上下文超过 {0}，KV 缓存放在内存里。", ["limit"]],
  ssd_mapping: ["内存不够放全部专家，会从 SSD 映射，非常慢。", []],
  ssd_mapping_hdd: ["模型在机械硬盘上，SSD 映射模式基本不可用。", []],
  polystrata_tables: ["PolyStrata 还会映射约 11.5 GB 的逐层表，内存少时会换页。", []],
  vram_below_engine_min: ["显存低于这个引擎建议的 {0} GiB。", ["min"]],
  gpus_ignored: ["这个引擎最多用 {0} 张卡，其余没有计入。", ["max"]],
  prealloc_pool: ["启动时预占显存池（{0}，比例 {1}）。", ["mode", "fraction"]],
  pool_over_free: ["预占的 {0} 超过当前空闲的 {1}，启动会失败；先关掉其它占显存的程序。", ["pool", "free"]],
  tp_not_divisible: ["注意力头数 {0} 不能被 {1} 张卡整除，不能全部用于张量并行。", ["heads", "gpus"]],
  kv_per_token: ["每个 token 的 KV 约 {0}。", ["bytes"]],
  device_map_spill: ["放不进显存的层会放到内存（device_map=\"auto\"），非常慢。", []],
  npu_estimate_coarse: ["只按系统内存粗算，没有计入 NPU 编译限制。", []],
  // local deployment
  disk_short: ["磁盘不够：要下载 {0}，只剩 {1}。", ["need", "free"]],
  vram_busy: ["其它程序正占着显存：方案要 {0}，现在空闲 {1}。启动前先关掉它们。", ["need", "free"]],
  ram_busy: ["现在空闲的内存不够：方案要 {0}，空闲 {1}。启动前先关掉一些程序。", ["need", "free"]],
  starters_no_card: ["没有独立显卡，下面的方案都用处理器计算，会比有显卡慢不少。", []],
  starters_none: ["目录里没有能在这台电脑上跑到 {0}K 上下文的模型。可以换一台看看，或用云端模型。", ["ctx"]],
  // recommendation reasons
  needs_conversion: ["需要先转换格式", []],
  verified: ["Xueness 实测跑通过", []],
  quality_measured: ["保留率是发布者实测的", []],
};

export const RETENTION_LABEL: Record<FitRetentionBasis, string> = {
  measured: "实测", vendor_estimate: "厂商估计", estimate: "按位数估计", unknown: "未知",
};

/** "保留 97%（实测）" for a quantisation; a dash when nothing is known. */
export function retentionText(value: number | null | undefined, basis: FitRetentionBasis | undefined): string {
  if (value === null || value === undefined || !basis || basis === "unknown") return "—";
  return tf("{0}%（{1}）", [Math.round(value * 100), t(RETENTION_LABEL[basis])]);
}

export function fitMessage(note: FitNote): string {
  if (note.code === "preset_note") return String((getLocale() === "en" ? note.params?.textEn : undefined) ?? note.params?.text ?? "");
  const entry = MESSAGES[note.code];
  if (!entry) return note.code;
  const [template, keys] = entry;
  const values = keys.map((key) => {
    const v = note.params?.[key];
    if (v === undefined) return "?";
    return BYTES.has(key) && typeof v === "number" ? fitBytes(v) : String(v);
  });
  return values.length ? tf(template, values) : t(template);
}

/** Server errors (fixed English texts from the model-fit API) → what to tell the user. */
const ERRORS: Array<[RegExp, string]> = [
  [/^(repository or file not found|invalid repository id)$/, "找不到这个仓库或文件，请检查名称。"],
  [/^the repository needs an access token$/, "这是受限仓库，需要访问令牌：先在 Hugging Face 上申请访问，再在「访问设置」里填入令牌。"],
  [/^the access token was not accepted$/, "令牌无效，或这个账号还没有获得该仓库的访问权限。"],
  [/^access to the repository was refused/, "仓库拒绝访问（受限或私有）：确认已在 Hugging Face 上获得授权，并填入令牌。"],
  [/answered (429|5\d\d)$|^no endpoint answered/, "Hugging Face 暂时连不上，请稍后再试；也可以在「访问设置」里允许改用 hf-mirror.com。"],
  [/^the server does not support partial reads$/, "服务器不支持分段读取，无法只读文件头。"],
  [/^read budget|^GGUF header is larger than/, "文件头超出读取上限，已停止读取。"],
  [/redirect/, "Hugging Face 返回了异常的跳转，已停止读取。"],
  [/^(not a GGUF file|unsupported GGUF version|GGUF header is truncated|implausible GGUF counts|unknown GGUF)/, "文件头无法解析，可能不是有效的 GGUF 文件。"],
  [/^expected an existing \.gguf file$/, "找不到这个 .gguf 文件，请填写完整路径。"],
  [/^source\.repo must be/, "仓库名格式不对，应为「所有者/名称」。"],
  [/^unknown hardware preset$/, "找不到这个硬件预设。"],
  [/^manual hardware needs/, "手动填写的显存或内存不正确。"],
  [/^the catalog has no such file$/, "目录已更新，这个文件不在了；请重新选择。"],
];

export function fitErrorText(message: string): string {
  const hit = ERRORS.find(([re]) => re.test(message));
  return hit ? t(hit[1]) : tf("评估失败：{0}", [message]);
}

export const STATUS_LABEL: Record<FitStatus, string> = {
  runnable: "能跑",
  runnable_with_offload: "能跑（部分卸载）",
  runnable_slow: "能跑但很慢",
  needs_conversion: "需要转换",
  not_estimated: "无法估算",
  unsupported: "不能跑",
};

export const SPEED_LABEL: Record<FitSpeed, string> = { fast: "快", medium: "中等", slow: "慢", very_slow: "很慢" };

export const PLACEMENT_LABEL: Record<string, string> = {
  full_gpu: "全部在显卡", expert_offload: "专家放内存", layer_offload: "部分层放内存", cpu_only: "只用 CPU",
  expert_cache: "热专家缓存", peer_expert: "双卡专家", prealloc: "预分配池", unified: "统一内存", npu: "NPU", ssd_paging: "从磁盘换页",
};

export const GROUP_LABEL: Record<string, string> = {
  gguf: "GGUF 引擎", "moe-hybrid": "MoE 混合引擎", "gpu-serving": "GPU 服务引擎", unified: "统一内存", npu: "NPU", cpu: "CPU 与特殊",
};

export const PRESET_GROUP_LABEL: Record<string, string> = { colab: "Google Colab", kaggle: "Kaggle", gpu: "显卡", mac: "Apple 芯片" };

export const GOAL_LABEL: Record<string, string> ={ quality: "质量优先", speed: "速度优先", long_context: "长上下文", serving: "多人服务" };
