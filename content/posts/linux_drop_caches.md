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

在 `/proc/meminfo` 和 `free` 的统计中，`Buffers` 主要指的是一块**为原始磁盘块提供临时存储的内存区域**。

它主要作为进程、内核与磁盘之间的一个中间缓冲区，用于**缓存文件系统在块设备上的元数据块（如目录块、inode 块、分配位图）以及原始块数据** 。

它可以参与块设备和文件系统元数据相关的 I/O，但不应笼统理解为“所有 I/O 设备的读写缓冲区”。



### Page Cache：文件数据的内存缓存

为了弥补内存与磁盘之间巨大的速度差距，Linux 会**将读写过的文件内容缓存在内存**中，这就是 Page Cache。 

读取已缓存的文件页时，如果命中 Page Cache，就可以减少磁盘访问；未命中时才需要从存储设备读取。Page Cache 也参与文件写入的缓冲和回写，其中的 脏页（被修改过、内容与磁盘上原文件不一致的数据）需要由内核在后台异步回写到持久存储。



脏页作为 Page Cache 的一部分存在，在 `free` 的输出中，`buff/cache` 这一列包含了 Page Cache 和 Buffer Cache，其中就混有脏页和干净页（Clean Page）。要查看脏页的精确数值，需要查看 `/proc/meminfo` 文件中的 `Dirty` 字段： 

```bash
cat /proc/meminfo | grep -i dirty
#该字段的数值单位通常是 kB，表示当前系统中所有等待写回磁盘的脏页总大小。
```

内核会根据页面活跃程度和内存压力自动管理这些缓存，不能简单理解为“只按读取频率排序，并依次删除最不常用的数据”。Linux 使用 **active/inactive 双链表**近似 LRU，页面先在 inactive 链表，被再次访问才提升到 active 链表；回收时优先扫描 inactive 链表，而非对全量页面做精确的“最不常用”排序。 



### Slab：内核对象缓存

Slab 是 Linux 内核中的一种**小对象内存分配器/缓存管理机制**，不是一种独立的内存类型。它用于高效地分配和释放内核中大量**大小固定、频繁创建销毁的小对象**（如 `inode`、`dentry`、文件描述符相关结构、网络连接结构等）。 其中：

- `SReclaimable`：内存压力下可能回收的 Slab 部分，例如：用于缓存 dentry 和 inode 的对象（dentry/inode 的**内存对象**在 Slab；它们在**磁盘上的元数据块**在 Buffers）。这部分内存**被计入了** `free` 的 `cache` 列；
- `SUnreclaim`：不能直接回收的部分，例如内核中正在活动的数据结构。这部分内存**没有被计入** `cache` 列，而是被算在了 `used`（已用内存）里。 

Slab 不是“很多 Page Cache 的实现方式”，二者属于不同的内核内存管理概念。写入 `drop_caches` 的 `2` 也只会尝试回收**可回收的** Slab 对象，而不是清空整个 Slab，部分对象可能因锁或上下文条件在本轮被跳过。dentry 和 inode 之间存在引用关系，inode 的回收往往需要 dentry 先被释放并经过 LRU 循环，不是一次写入就能全部清掉的。要查看 Slab 的精确数值，需要查看 `/proc/meminfo` 文件中的 `slab` 字段：

```bash
grep -i slab /proc/meminfo
#这会列出 Slab、SReclaimable 和 SUnreclaim 的详细数值。free 命令只是从这些底层数据中选取SReclaimable 来参与 cache 的计算。
```





## 正确理解 `free` 输出

查看以易读单位显示的内存统计：

```bash
free -h
```

较新的 `free` 输出中，各列与 `/proc/meminfo` 的关系如下：

| `free` 列 | 含义 |
|---|---|
| `free` | 当前完全未使用的内存 |
| `buffers` | 缓存块设备数据，主要是文件系统在磁盘上的元数据块（如目录块、inode 块、分配位图）及原始块数据 |
| `cache` | 包含缓存文件系统的实际内容数据和可回收 Slab（主要对应 `Cached` 和 `SReclaimable` ） |
| `buff/cache` | `buffers` 与 `cache` 之和，不是一个新的独立缓存类型 |
| `available` | 在不发生交换的前提下，估算可用于启动新应用的内存 |

`cache` 列由 `/proc/meminfo` 的 `Cached` 和 `SReclaimable` 构成；其中 `Cached` 还包含 `Shmem`（tmpfs、`/dev/shm` 等）。这部分不像干净文件页那样可随时丢弃，判断可用内存仍应以 `available` 为准。 



如果需要将 `buffers` 和 `cache` 分成两列查看，可以使用：

```bash
free -w -h
#较新的 procps-ng（通常 3.3.10 之后）支持 -w；旧版本可用 free -h 后手动从 /proc/meminfo 读取 Buffers 和 Cached 来对照。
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

> **注意**：以下命令需要 root 权限。写入 drop_caches 是非破坏性操作（non-destructive），指不会丢失数据（脏页不会被丢弃，也不会损坏文件系统）。但不等于没有性能代价，这个操作可能造成明显的短期性能下降。`1`、`2`、`3` 应按需选择，不要机械地依次执行。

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

注意：即使不执行 `sync`，`drop_caches` 也不会释放脏对象，它只丢弃干净缓存，也就是说，`sync` 不是 `drop_caches` 的**前置条件**，而是**提高回收量的手段**。 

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
