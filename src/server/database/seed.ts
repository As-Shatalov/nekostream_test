import type { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { now, uid } from './values.ts';
import type { createTagRepository } from './tags.ts';

export function createDatabaseSeeder(db:DatabaseSync,{ensureTag,setVideoTags}:ReturnType<typeof createTagRepository>) {
function seedTaxonomy() {
  const categories = [
    ['anime', 'Anime', 'Аниме, анимация и культура фандомов'],
    ['games', 'Games', 'Игры, стримы, обзоры и разработка'],
    ['music', 'Music', 'Музыка, каверы и концерты'],
    ['tech', 'Tech', 'Технологии, железо, ИИ и разработка'],
    ['art', 'Art', 'Рисование, дизайн и творчество'],
    ['education', 'Education', 'Обучение, наука и разборы'],
    ['irl', 'IRL', 'Vlog, жизнь, путешествия и прочее']
  ];
  const insert = db.prepare('INSERT OR IGNORE INTO categories (id,slug,name,description,active,sort_order,created_at) VALUES (?,?,?,?,1,?,?)');
  categories.forEach(([slug, name, description], index) => insert.run(uid(), slug, name, description, index, now()));
  ensureTag(process.env.DEFAULT_VIDEO_TAG || 'NekoStream', true);
}

function seedIfEmpty() {
  seedTaxonomy();
  const count = db.prepare('SELECT COUNT(*) AS c FROM videos').get() as { c: number };
  if (count.c > 0) {
    const untagged = db.prepare(`SELECT id,category FROM videos v WHERE NOT EXISTS (SELECT 1 FROM video_tags vt WHERE vt.video_id=v.id)`).all() as Array<{ id: string; category: string }>;
    for (const video of untagged) setVideoTags(video.id, [process.env.DEFAULT_VIDEO_TAG || 'NekoStream', video.category], 'system');
    return;
  }

  const insertUser = db.prepare(`
    INSERT INTO users (id,email,username,display_name,password_hash,avatar_url,banner_url,bio,role,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `);
  const creators = [
    ['mika@example.invalid','mika','Mika','https://i.pravatar.cc/160?img=47','https://picsum.photos/seed/mikabanner/1200/300','Аниме, арт и уютные стримы.'],
    ['pixel@example.invalid','pixelfox','PixelFox','https://i.pravatar.cc/160?img=12','https://picsum.photos/seed/pixelbanner/1200/300','Игры, технологии и немного хаоса.'],
    ['luna@example.invalid','lunasound','Luna Sound','https://i.pravatar.cc/160?img=32','https://picsum.photos/seed/lunabanner/1200/300','Музыка, каверы и лайвы.'],
    ['neko@example.invalid','nekolab','NekoLab','https://i.pravatar.cc/160?img=5','https://picsum.photos/seed/nekobanner/1200/300','Эксперименты, ИИ и железо.']
  ];
  const ids: string[] = [];
  for (const c of creators) {
    const id = uid(); ids.push(id);
    insertUser.run(id,c[0],c[1],c[2],bcrypt.hashSync(uid(),10),c[3],c[4],c[5],'user',now());
  }

  const samples = [
    ['Ночь в неоновом Токио — speedpaint','Art','https://storage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4'],
    ['Я собрал мини-ПК для локального ИИ','Tech','https://storage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4'],
    ['Лучшие инди-игры недели','Games','https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4'],
    ['Lo-fi live session: rain room','Music','https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4'],
    ['Как работает recommendation feed','Education','https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerFun.mp4'],
    ['VRM персонаж за один вечер','Tech','https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerJoyrides.mp4'],
    ['Аниме-фоны: свет и глубина','Anime','https://storage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4'],
    ['24 часа делаю игру про кота','Games','https://storage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4'],
    ['Город после дождя — cinematic walk','IRL','https://storage.googleapis.com/gtv-videos-bucket/sample/WeAreGoingOnBullrun.mp4'],
    ['Синтезатор из ничего: саунд-дизайн','Music','https://storage.googleapis.com/gtv-videos-bucket/sample/VolkswagenGTIReview.mp4'],
    ['Почему локальные модели снова интересны','Tech','https://storage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4'],
    ['Рисую персонажа по 3 цветам','Art','https://storage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4']
  ];
  const insertVideo = db.prepare(`
    INSERT INTO videos (id,creator_id,title,description,video_url,thumbnail_url,category,visibility,status,duration_seconds,views,likes,dislikes,favorites_count,comments_count,published_at,created_at,original_video_url,hls_master_url,processing_progress,processing_stage,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  samples.forEach((v,i)=>{
    const id = uid();
    const t = new Date(Date.now()-i*8.5*3600000).toISOString();
    insertVideo.run(id,ids[i%ids.length],v[0],'Демо-видео NekoStream. Здесь будет описание автора, ссылки и главы.',v[2],`https://picsum.photos/seed/neko${i+1}/1280/720`,v[1],'public','published',300+i*41,1200+i*873,80+i*17,i%4,20+i*5,4+i,t,t,v[2],'',100,'ready',t);
    setVideoTags(id, [process.env.DEFAULT_VIDEO_TAG || 'NekoStream', v[1]], 'system');
  });

  const insertStream = db.prepare(`INSERT INTO streams (id,creator_id,title,category,thumbnail_url,hls_url,status,viewer_count,scheduled_for,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  insertStream.run(uid(),ids[0],'Рисуем новый аватар вместе','Art','https://picsum.photos/seed/live1/1280/720','https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8','live',482,null,now());
  insertStream.run(uid(),ids[1],'Ночной ranked + болтовня','Games','https://picsum.photos/seed/live2/1280/720','https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8','live',251,null,now());
  insertStream.run(uid(),ids[2],'Акустический сет','Music','https://picsum.photos/seed/live3/1280/720','','upcoming',0,new Date(Date.now()+86400000).toISOString(),now());
}
return {seedIfEmpty};
}
