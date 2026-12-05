\# 文桥 Literary Bridge（暂定名）· v0.5



知乎黑客松 S3「湾区共创季」参赛作品 · 赛道 C（AI × 出海 · 跨文化与出海 AI 工具）。



中英双向跨文化理解平台：自然译文 + 文化信息损耗图 + 关键文化元素 + 不可译点五问 +

双视角对照 + 互动理解题 + 社交语境得体回复建议。界面语言跟随目标语言；原文始终保留原貌。



\*\*v0.5 变更\*\*：AI 引擎接入\*\*知乎开放平台·直答 API\*\*（`zhihu-zhida` Provider）。

得益于 v0.4 的 Provider 架构，本次仅修改 `lib/core.js` 一个代码文件；

配置 `ZHIHU\_ACCESS\_SECRET` 后自动启用，未配置时回落 OpenAI 兼容接口或示例模式。



\## AI Provider 说明



| Provider | 启用条件 | 用途 |

| --- | --- | --- |

| zhihu-zhida（当前） | 服务端环境变量 ZHIHU\_ACCESS\_SECRET | 知乎开放平台直答 API，model 默认 zhida-fast-1p5 |

| openai-compatible（备用） | LLM\_API\_BASE + LLM\_MODEL + LLM\_API\_KEY | 智谱 / DeepSeek 等兼容端点 |

| 示例模式 | 以上均未配置 | 7 个预置案例完整体验，界面明确标注「预置示例数据」 |



直答接口要点（依据官方文档）：`POST https://developer.zhihu.com/v1/chat/completions`，

请求头 `Authorization: Bearer <Access Secret>` 与 `X-Request-Timestamp`（秒级 Unix 时间戳），

请求体 `{model, messages, stream:false}`。密钥只存服务端，绝不写入代码、前端或日志。

额度有限（以开放平台控制台实时显示为准），本项目限频默认 10 次/分/IP。



\## 项目结构



