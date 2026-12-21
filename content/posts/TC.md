---
title: "TC 流量限速与整形"
date: 2025-01-17T16:58:12+08:00
draft: true
tags:
  - Networking
description: 使用 wondershaper 工具对 Linux 下的网络接口限速
---

# TC 流量限速与整形

> **适用场景**
>
> 在测试环境对网卡做带宽限速、模拟时延和丢包，用于验证应用在高延迟/弱网下的表现。

> **⚠️ 操作风险**
>
> 限速与 netem 规则会**立即影响对应网卡的真实流量**，包括 SSH 等管理连接。请**不要在承载生产流量或当前 SSH 登录所用的网卡上直接操作**，优先在测试机或独立网卡上进行，并记下原始规则以便恢复。

------

## 一、网络接口限速

安装依赖软件包（基于 tc 命令实现）：

```bash
yum install iproute-tc						
```

下载 wondershaper 软件包：

```bash
git clone https://github.com/magnific0/wondershaper.git     
```

添加快捷软链接：

```bash
ln -s /root/wondershaper-master/wondershaper /usr/local/sbin/wondershaper	
```

添加限速策略：

```bash
#-a（接口）、-d(下载) 、-u（上传） 单位（kb）
wondershaper -a 接口名 -d 下载带宽 -u 上传带宽			
```

查看限速策略：

```bash
wondershaper -s -a 接口名
```

删除限速策略：

```bash
wondershaper -c -a 接口名
```

使用示例：

```bash
#对enp1s0接口的下载带宽进行限速，限速为20MB
wondershaper -a enp1s0 -d 20480 -u 20480    
```

------

## 二、模拟时延和丢包率

安装依赖软件包：

```bash
yum install iproute-tc kernel-modules-extra -y    
```

模拟网卡延迟（100ms 为设定值，20ms 为浮动值）：

```bash
tc qdisc add dev enp2s0 root netem delay 100ms 20ms
```

模拟网卡丢包率（25%）：

```bash
tc qdisc add dev enp2s0 root netem loss  25%
```

查看网卡传输配置：

```bash
tc qdisc show dev enp2s0
```

------

## 三、验证与恢复

验证当前规则：

```bash
tc qdisc show dev enp2s0
```

清除 netem 规则（恢复网卡原状）——**这是原文缺少的关键步骤**，添加 netem 后务必用下面的命令清除，否则时延/丢包会一直生效：

```bash
tc qdisc del dev enp2s0 root netem
```

> **提示**：`tc qdisc add` 会覆盖该网卡原有的根 qdisc。若网卡原本配置了复杂队列规则，清除后需按实际情况重新配置。
