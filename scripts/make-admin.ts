import { db } from '../src/server/db.ts';

const email=process.argv[2]?.toLowerCase();
if(!email){console.error('Использование: npm run make-admin -- your@email.com');process.exit(1)}
const user=db.prepare('SELECT id,email,username,role FROM users WHERE email=?').get(email) as any;
if(!user){console.error('Пользователь не найден. Сначала зарегистрируйся на сайте.');process.exit(1)}
db.prepare("UPDATE users SET role='admin' WHERE id=?").run(user.id);
console.log(`Готово: ${user.username} (${user.email}) теперь admin.`);
