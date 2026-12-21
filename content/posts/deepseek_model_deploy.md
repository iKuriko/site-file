---
title: "DeepSeek 本地大模型部署"
date: 2026-04-10T16:57:02+08:00
draft: true
tags:
  - GPUOps
description: 在 GB200 服务器上拉起 deepseek 大模型
---

# 实战：在 GB200 上用 vLLM 部署 DeepSeek-R1-0528

> **环境元数据**
>
> - **硬件**：GB200 服务器，4 张 GPU 张量并行（`--tensor-parallel-size 4`）
> - **模型**：DeepSeek-R1-0528（BF16 权重）
> - **推理框架**：vLLM（`vllm/vllm-openai` 镜像）
> - **服务接口**：OpenAI 兼容接口，端口 8000

------

## 前置条件

- 已安装 NVIDIA 驱动，`nvidia-smi` 能正常看到 GPU；
- 已安装 Docker，且能拉取 `vllm/vllm-openai` 镜像；
- 模型权重体积较大，确认 `/root` 所在分区有足够磁盘空间；
- 以下命令以 root 用户执行，模型路径请按实际目录调整。

------

## 一、准备 Python 环境并下载模型

安装 Python 3.10 与虚拟环境，用于运行 Hugging Face 下载工具：

```bash
apt update
apt install -y software-properties-common
add-apt-repository ppa:deadsnakes/ppa
apt install -y python3.10 python3.10-venv python3.10-dev python3.10-distutils
```

创建虚拟环境并安装下载工具：

```bash
python3.10 -m venv deepseek-env-py310
source deepseek-env-py310/bin/activate
pip install huggingface_hub
```

下载 [DeepSeek-R1-0528](<https://huggingface.co/deepseek-ai/DeepSeek-R1-0528/tree/main>) 到本地目录：

```bash
hf download deepseek-ai/DeepSeek-R1-0528 --local-dir ./deepseek-r1-0528
```

------

## 二、配置 GPU 容器运行时

安装 NVIDIA Container Toolkit，让容器能访问宿主机 GPU：

```bash
apt-get install -y nvidia-container-toolkit
nvidia-ctk runtime configure --runtime=docker
systemctl restart docker
```

------

## 三、拉起模型服务

用 vLLM 启动 OpenAI 兼容接口：

```bash
docker run -itd \
  --name vllm-gb200 \
  --gpus all \
  --ipc=host \
  --network host \
  -v /root/deepseek-r1-0528:/models/deepseek-r1-0528  \
  vllm/vllm-openai:latest \
  --model /models/deepseek-r1-0528 \
  --trust-remote-code \
  --dtype bfloat16 \
  --kv-cache-dtype fp8 \
  --tensor-parallel-size 4 \
  --gpu-memory-utilization 0.95 \
  --max-model-len 32768 \
  --max-num-seqs 128 \
  --enforce-eager --enable-auto-tool-choice  --tool-call-parser hermes
```

主要参数说明：

- `--tensor-parallel-size 4`：4 卡张量并行，需与可见 GPU 数量匹配；
- `--dtype bfloat16`：权重精度，`--kv-cache-dtype fp8` 用于降低 KV 缓存显存占用；
- `--gpu-memory-utilization 0.95`：显存使用比例，显存紧张时可调低；
- `--max-model-len 32768`：最大上下文长度。

查看加载进度，出现服务监听地址或接口可访问即表示启动完成：

```bash
docker logs -f vllm-gb200
```

------

## 四、调用测试

服务就绪后，用 OpenAI 兼容接口发起请求：

```bash
curl http://localhost:8000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "/models/deepseek-r1-0528",
    "messages": [
      {"role": "user", "content": "介绍一下量子计算的基本原理。"}
    ],
    "max_tokens": 100,
    "temperature": 0.7
  }'
```

> **说明**：`model` 字段需与启动时的 `--model` 参数保持一致，否则接口会报模型不存在。

------

## 五、服务管理与常见问题

```bash
# 查看容器状态
docker ps -f name=vllm-gb200

# 停止并删除容器
docker stop vllm-gb200
docker rm vllm-gb200
```

启动失败时可按以下顺序排查：

- **显存不足（OOM）**：调低 `--gpu-memory-utilization` 或减小 `--max-model-len`；
- **模型路径错误**：确认 `--model` 指向容器内实际挂载路径，且权重文件完整；
- **张量并行数不匹配**：确认 `--tensor-parallel-size` 不超过可见 GPU 数量。
