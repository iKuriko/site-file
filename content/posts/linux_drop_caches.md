---
title: "Linux Buffer/Cache 与 drop_caches 清理"
date: 2026-12-21T11:42:41+08:00
draft: true
tags:
  - LinuxOps
description: 理解 Linux free 输出中的 Buffers、Page Cache、Slab 与 buff/cache，并在测试或排障时正确使用 drop_caches
---

> **适用范围**
>
> - **系统**：提供 `/proc/meminfo` 和 `/proc/sys/vm/drop_caches` 接口的 Linux 系统
> - **工具**：`free`、`sync` 和 root 权限 shell
> - **定位**：缓存原理与测试、调试方法，不作为生产环境的常规内存优化手段

## 先区分 Buffers、Page Cache 和 Slab

### Buffers：原始磁盘块的内核缓冲

在 `/proc/meminfo` 和 `free` 的统计中，`Buffers` 主要指用于原始磁盘块的临时内核缓冲。它可以参与块设备和文件系统元数据相关的 I/O，但不应笼统理解为“所有 I/O 设备的读写缓冲区”。

### Page Cache：文件数据的内存缓存

Page Cache 使用 RAM 缓存文件系统数据，不是 CPU 与内存之间的 L1/L2/L3 Cache。

读取已缓存的文件页时，如果命中 Page Cache，就可以减少磁盘访问；未命中时才需要从存储设备读取。Page Cache 也参与文件写入的缓冲和写回，其中的脏页需要由内核写回持久存储。

内核会根据页面活跃程度和内存压力自动管理这些缓存，不能简单理解为“只按读取频率排序，并依次删除最不常用的数据”。

### Slab：内核对象缓存

Slab 分配器管理内核数据结构使用的内存，例如目录项缓存（dentry）和 inode 缓存。其中：

- `SReclaimable`：内存压力下可能回收的 Slab 部分；
- `SUnreclaim`：不能直接回收的部分。

Slab 不是“很多 Page Cache 的实现方式”，二者属于不同的内核内存管理概念。写入 `drop_caches` 的 `2` 也只会尝试回收**可回收的** Slab 对象，而不是清空整个 Slab。

## 正确理解 `free` 输出

查看以易读单位显示的内存统计：

```bash
free -h
```

较新的 `free` 输出中，各列与 `/proc/meminfo` 的关系如下：

| `free` 列 | 含义 |
|---|---|
| `free` | 当前完全未使用的内存 |
| `buffers` | 内核 Buffers，对应 `/proc/meminfo` 的 `Buffers` |
| `cache` | Page Cache 与可回收 Slab，主要对应 `Cached` 和 `SReclaimable` |
| `buff/cache` | `buffers` 与 `cache` 之和，不是一个新的独立缓存类型 |
| `available` | 在不发生交换的前提下，估算可用于启动新应用的内存 |

如果需要将 `buffers` 和 `cache` 分成两列查看，可以使用：

```bash
free -w -h
```

**不要只看 `free` 很小就判断内存不足。** Linux 会利用暂时空闲的 RAM 缓存文件数据，并在应用需要内存时自动回收合适的缓存。判断能否继续分配内存时，通常更应关注 `available`，同时结合 Swap、OOM 日志和具体进程的内存使用情况。

## 为什么通常不需要手动清理

缓存占用内存并不等于内存泄漏。相反，缓存命中通常能减少磁盘 I/O、提高访问速度；当其他部分需要内存时，内核会自动回收 Page Cache、dentry、inode 等可回收对象。

手动丢弃缓存后，系统需要重新从磁盘读取数据并重建内核对象，可能增加 I/O 和 CPU 开销。因此：

- 不建议把清理缓存设置成定时任务；
- 不建议用它处理应用内存泄漏或持续的内存不足；
- 生产环境执行前应评估业务访问延迟和存储压力；
- 它更适合测试冷缓存性能、复现问题或进行针对性调试。

## 手动清理 Buffer/Cache

> **注意**：以下命令需要 root 权限。写入 `drop_caches` 通常是非破坏性操作，但可能造成明显的短期性能下降。`1`、`2`、`3` 应按需选择，不要机械地依次执行。

### 一、清理前先记录并写回脏数据

记录当前内存状态：

```bash
free -h
```

执行 `sync`，将待写回的数据同步到持久存储：

```bash
sync
```

`sync` 本身不会清空缓存。它可以让更多脏对象完成写回，使后续操作能够回收更多干净对象。

### 二、按需选择一种清理方式

仅释放 Page Cache：

```bash
echo 1 > /proc/sys/vm/drop_caches
```

仅释放可回收的 Slab 对象，包括 dentry 和 inode 缓存：

```bash
echo 2 > /proc/sys/vm/drop_caches
```

同时释放 Page Cache 和上述可回收 Slab 对象：

```bash
echo 3 > /proc/sys/vm/drop_caches
```

`/proc/sys/vm/drop_caches` 是一个通过写入特定值触发动作的接口，不是用于持续控制缓存增长的开关，也不需要在清理后“写回 0”。

### 三、检查清理后的状态

再次查看整体统计：

```bash
free -h
```

也可以直接查看相关字段：

```bash
grep -E '^(MemFree|MemAvailable|Buffers|Cached|SReclaimable):' /proc/meminfo
```

清理后可能看到 `buff/cache` 减少、`free` 增加，但下降幅度因系统当前状态而异。不要预期它们一定降为零，原因包括：

- 脏对象不会被该操作释放；
- 正在使用或不可回收的对象会保留；
- 后续文件访问会立即开始重建缓存。

## 清理后如何恢复

不需要执行专门的恢复命令，也没有命令能把原缓存内容立即恢复到清理前的状态。

随着文件和内核对象再次被访问，缓存会由 Linux 自动重建。重建期间的首次访问可能变慢，这是清理缓存带来的正常代价。

## 常见误区

1. **“buff/cache 很高，所以内存不足”**：不一定，应结合 `available`、Swap 和应用状态判断。
2. **“执行 echo 3 可以解决内存泄漏”**：不能。它不会修复应用泄漏，也不会清空进程正常占用的内存。
3. **“echo 1、2、3 应该依次执行”**：不需要，按目标选择一种即可。
4. **“清理后缓存越低越好”**：缓存通常有助于性能，长期维持很低反而可能增加磁盘 I/O。
5. **“drop_caches 可以清理 Swap 或所有进程内存”**：不能，它只针对文档所述的干净缓存和可回收内核对象。

## 参考资料

- [Linux Kernel Documentation：/proc/sys/vm/drop_caches](https://docs.kernel.org/admin-guide/sysctl/vm.html#drop-caches)
- [proc_meminfo(5)：Buffers、Cached、SReclaimable 与 MemAvailable](https://man7.org/linux/man-pages/man5/proc_meminfo.5.html)
- [free(1)：buffers、cache、buff/cache 与 available](https://man7.org/linux/man-pages/man1/free.1.html)
