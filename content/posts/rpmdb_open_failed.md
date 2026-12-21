---
title: "修复 RPM 数据库损坏错误"
date: 2026-02-12T16:42:54+08:00
draft: true
tags:
  - LinuxOps
description: rpm 被玩坏时，报错问题解决
---

# 修复 RPM 数据库损坏错误

> **适用场景**
>
> 执行 `rpm`/`yum`/`dnf` 时报 `rpmdb open failed`、`DB_RUNRECOVERY` 等数据库损坏错误，且确认是 Berkeley DB 文件损坏而非磁盘故障。

> **⚠️ 操作风险**
>
> 下面的步骤会**删除 `/var/lib/rpm/__db.*` 并重建 RPM 数据库**。重建通常能找回已安装软件包记录，但**不保证 100% 完整**。操作前请务必先备份数据库目录，并确保有可回退方式（如系统快照或可重装环境）。

------

## 一、确认报错现象

典型报错如下：

```bash
…………

error: rpmdb: BDB0113 Thread/process 65218/139733911608192 failed: BDB1507 Thread died in Berkeley DB library
error: db5 error(-30973) from dbenv->failchk: BDB0087 DB_RUNRECOVERY: Fatal error, run database recovery
error: cannot open Packages index using db5 -  (-30973)
error: cannot open Packages database in /var/lib/rpm
Error: Error: rpmdb open failed
```

------

## 二、备份数据库（务必先做）

重建前先备份整个 rpm 数据库目录，出现问题可回滚：

```bash
mkdir -p /root/rpmdb-backup
cp -a /var/lib/rpm /root/rpmdb-backup/
```

------

## 三、删除损坏的数据库文件并重建

删除 rpm 数据库：

```bash
cd /var/lib/rpm
```

```bash
rm -f __db.*  
```

新建 rpm 数据库：

```bash
rpm --rebuilddb
```

------

## 四、刷新元数据与缓存

刷新仓库元数据：

```bash
dnf update --refresh
```

删除所有 yum 缓存：

```bash
rm -r /var/cache/dnf
```

------

## 五、验证

重建后确认 rpm 数据库可正常查询、包管理器不再报错：

```bash
rpm -qa | head
```

```bash
dnf check
```

------

## 六、回滚

若重建后查询异常，用第二步的备份恢复：

```bash
rm -rf /var/lib/rpm
cp -a /root/rpmdb-backup/rpm /var/lib/rpm
rpm --rebuilddb
```
