'use strict';

/**
 * wasActiveMember(memberships, userId, dateStr)
 * Returns true if the user was an active group member on the given date.
 * memberships: [{ userId, joinedAt, leftAt }]
 */
function wasActiveMember(memberships, userId, dateStr) {
  const d = new Date(dateStr);
  return memberships.some(m => {
    if (m.userId !== userId && m.user_id !== userId) return false;
    const uid = m.userId ?? m.user_id;
    if (uid !== userId) return false;
    const joined = new Date(m.joinedAt ?? m.joined_at);
    const leftAt = m.leftAt ?? m.left_at;
    const left   = leftAt ? new Date(leftAt) : null;
    return d >= joined && (!left || d <= left);
  });
}

/**
 * getActiveMembersOnDate(memberships, dateStr)
 * Returns array of userIds active on the given date.
 */
function getActiveMembersOnDate(memberships, dateStr) {
  const d = new Date(dateStr);
  return memberships
    .filter(m => {
      const joined = new Date(m.joinedAt ?? m.joined_at);
      const leftAt = m.leftAt ?? m.left_at;
      const left   = leftAt ? new Date(leftAt) : null;
      return d >= joined && (!left || d <= left);
    })
    .map(m => m.userId ?? m.user_id);
}

module.exports = { wasActiveMember, getActiveMembersOnDate };
