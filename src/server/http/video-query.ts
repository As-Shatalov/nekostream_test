export const videoSelect = `
SELECT v.*, u.username, u.display_name AS creator_name, u.avatar_url AS creator_avatar,
       (SELECT COUNT(*) FROM follows f WHERE f.creator_id = u.id) AS followers
FROM videos v JOIN users u ON u.id = v.creator_id`;
