/**
 * 内置离线视觉素材目录（16:9 通用底图 + 3D 玻璃拟态透明底贴纸）
 * 文件位于 public/builtin_media/，构建后随前端静态资源一并打包，零外网依赖。
 *
 * @author luyongqiang
 * @date 2026-12-27
 */

export interface BuiltinVisualAsset {
  id: string;
  category: 'background' | 'sticker';
  url: string;
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
}

export const BUILTIN_VISUAL_ASSETS: BuiltinVisualAsset[] = [
  {
    id: 'bg_tech_wave',
    category: 'background',
    url: '/builtin_media/bg_tech_wave.jpg',
    nameZh: '深空科技光浪',
    nameEn: 'Deep Tech Wave',
    descZh: '16:9 片头/片尾/章节底图',
    descEn: '16:9 Intro / Outro Backdrop',
  },
  {
    id: 'bg_frosted_aurora',
    category: 'background',
    url: '/builtin_media/bg_frosted_aurora.jpg',
    nameZh: '磨砂极光质感',
    nameEn: 'Frosted Aurora',
    descZh: '16:9 暖金青蓝极光底图',
    descEn: '16:9 Warm Aurora Backdrop',
  },
  {
    id: 'sticker_like',
    category: 'sticker',
    url: '/builtin_media/sticker_like.png',
    nameZh: '3D 点赞',
    nameEn: '3D Like',
    descZh: '透明底玻璃拟态贴纸',
    descEn: 'Transparent Glass Sticker',
  },
  {
    id: 'sticker_idea',
    category: 'sticker',
    url: '/builtin_media/sticker_idea.png',
    nameZh: '3D 灵感灯泡',
    nameEn: '3D Idea Bulb',
    descZh: '干货/重点提示贴纸',
    descEn: 'Key Insight Sticker',
  },
  {
    id: 'sticker_star',
    category: 'sticker',
    url: '/builtin_media/sticker_star.png',
    nameZh: '3D 收藏星星',
    nameEn: '3D Favorite Star',
    descZh: '引导收藏/三连贴纸',
    descEn: 'Favorite / Bookmark Sticker',
  },
  {
    id: 'sticker_bell',
    category: 'sticker',
    url: '/builtin_media/sticker_bell.png',
    nameZh: '3D 订阅铃铛',
    nameEn: '3D Subscribe Bell',
    descZh: '引导订阅/开启通知',
    descEn: 'Subscribe Notification Sticker',
  },
  {
    id: 'sticker_rocket',
    category: 'sticker',
    url: '/builtin_media/sticker_rocket.png',
    nameZh: '3D 效率火箭',
    nameEn: '3D Rocket',
    descZh: '效率提升/起飞提示',
    descEn: 'Boost / Launch Sticker',
  },
  {
    id: 'sticker_alert',
    category: 'sticker',
    url: '/builtin_media/sticker_alert.png',
    nameZh: '3D 避坑感叹号',
    nameEn: '3D Alert',
    descZh: '注意事项/避坑提醒',
    descEn: 'Warning / Pitfall Sticker',
  },
];

/** 读取本地静态资源并转为 Data URL，供后端落盘为工程素材 */
export async function fetchUrlAsDataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`加载内置素材失败 (${res.status}): ${url}`);
  }
  const blob = await res.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取内置素材二进制失败'));
    reader.readAsDataURL(blob);
  });
}
