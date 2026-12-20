# ניהול מלאי רכבים

אפליקציית ווב בעברית (RTL) לניהול מלאי רכבים. Node 22+, Express, Postgres. אין שלב build.

## הפעלה
```bash
npm install
npm start          # http://localhost:3000
npm test           # בדיקת עשן מלאה
```
בהפעלה הראשונה נוצרים 3 משתמשים (מנהל, משתמש 1, משתמש 2) והסיסמאות מודפסות **פעם אחת** בקונסול.
אימיילים: `ADMIN_EMAIL`, `USER1_EMAIL`, `USER2_EMAIL` (ברירת מחדל `admin@example.com` וכו'). את הסיסמאות והאימיילים אפשר להחליף במסך "משתמשים".

## התחברות עם Google
1. ב-[Google Cloud Console](https://console.cloud.google.com/apis/credentials) צרו OAuth Client מסוג Web application.
2. הוסיפו Authorized redirect URI: `${BASE_URL}/auth/google/callback`.
3. הריצו עם משתני סביבה:
```bash
GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... BASE_URL=https://your.domain npm start
```
נכנסים רק משתמשים שהמנהל הוסיף מראש לפי אימייל (כך שלא כל בעל חשבון גוגל יכול להיכנס). כשמוגדר Google, מופיע כפתור כניסה במסך ההתחברות.

## יכולות נוספות
- **סטטוסים:** בדרך, במכולה, נפרק ממכולה, בהרכבה, מורכב תקול, מורכב תקין, בחנות, נמכר.
- **מיקום, צבע ופרטי מכירה** (לקוח, מחיר, תאריך). מעבר ל"נמכר" ממלא תאריך מכירה אוטומטית אם ריק.
- **סיכום:** כמה רכבים בכל סטטוס, תקלות פתוחות, מכירות לפי חודש וטבלת דגמים.
- **ייצוא לאקסל** לפי מסנני החיפוש הנוכחיים, **וייבוא מאקסל** (עם תבנית להורדה ומצב "בדיקה בלבד").
- **ארכיון** (מנהל בלבד): הרכב מוסתר מהחיפוש אך נשמר עם כל ההיסטוריה. אין מחיקה.
- **דומיין גוגל:** עם `GOOGLE_ALLOWED_DOMAIN=company.co.il` כל משתמש מהדומיין נוצר אוטומטית כמשתמש רגיל בכניסה הראשונה (המנהל יכול להשבית או לשדרג).
- סרטונים נשמרים כקישור (YouTube/Drive) ולא כקובץ.

## פריסה ל-Vercel
1. ייבאו את הריפו ל-Vercel (Framework: Express, מזוהה אוטומטית).
2. ב-Storage הוסיפו מסד **Neon Postgres** מה-Marketplace וחברו לפרויקט. המשתנים `DATABASE_URL`/`POSTGRES_URL` מוזרקים לבד.
3. הגדירו משתני סביבה: `ADMIN_EMAIL`, `ADMIN_PASSWORD` (המנהל הראשון נוצר בבקשה הראשונה), ואופציונלית משתני Google.
4. תמונות נשמרות במסד הנתונים (הדפדפן מקטין אותן ל-1600px לפני העלאה, בגלל מגבלת 4.5MB של Vercel).
בלי `DATABASE_URL` מקומית נעשה שימוש ב-Postgres מוטמע (PGlite) בתיקיית `data/pgdata`.

## פריסה עם Docker
```bash
docker build -t vehicle-inventory .
docker run -p 3000:3000 -v inventory-data:/data -e BASE_URL=https://your.domain vehicle-inventory
```

## תיעוד שינויים
כל פעולה נשמרת ב-`audit_log` עם המשתמש, הזמן, והערך הישן והחדש: יצירה, שינוי כל שדה (כולל סטטוס), פתיחה/טיפול בתקלה, הוספה/הסרה של תמונה. מוצג בכרטיס הרכב. בנוסף לכל רכב נשמר "נוצר ע"י" ו"עודכן לאחרונה ע"י".

## משתני סביבה
`PORT`, `BASE_URL`, `DATA_DIR` (ברירת מחדל `./data`: מסד הנתונים והתמונות), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
**גיבוי:** ב-Neon יש גיבויים מובנים; מקומית מספיק להעתיק את `DATA_DIR`.
