# Request for two views, a traffic page and a performance page

What the project owner said on 27 December 2026, transcribed from voice:

> หนึ่งเลยอ่ะมันจะต้องง่ายใช้งานง่ายเหมาะกับ solo dev เหมาะกับทีมขนาดเล็กเหมาะกับสตาร์ทอัพ [...] agenda แรกความ simple มันต้องมาก่อน แต่ความ simple นั้นอ่ะมันจะต้องไม่ไปลดขนาดข้อมูลที่เก็บ

> ฉันอยากลดความเทคนิคอลลงเนาะ [...] มันควรที่จะมีวิวทั้งสองแบบทั้งแบบ simple แบบ advanced ใช้เป็นคำว่า normal กับ advanced ก็ได้ user ควรที่จะสามารถ look up ได้ทั้งสองแบบหมายถึงเขาเลือกดูได้เอง [...] แต่ว่าเปิดมามันจะต้องมาเป็น normal ก่อน โหมด advanced คนจะใช้น้อยแต่ถ้ามันเป็น professional ในสายงานนั้นจริงๆอ่ะมันก็ควรที่จะมี tools มี dashboard

> ฉันอยากได้ tabs ซ้ายมือเพิ่มคือ tab traffic เนาะ [...] ดู total request ดู request per minute มี error rate มี data transfer อืมแล้วก็มี [chart] ในการแสดง [...] เรามีแท็บสำหรับ performance ไหมอะไรอย่างเงี้ยหรือว่ามันสามารถเอาไปแอพพลายอะไรกับของเดิมที่เรามีได้ไหม

> ถ้าสโคปมันใหญ่เกินมันจะใหญ่เกินตัวของโปรเจกต์จบแล้ว [...] ข้อมูลที่เราเก็บฉันคิดว่าเราจะเก็บกันประมาณนี้แหละอาจจะมีเพิ่มเติมเล็กน้อยอันนี้ได้

In English: it has to be easy for one developer, a small team or a startup, and simple comes first, but without storing less. It should sound less technical. Everyone can choose between two views, Normal and Advanced, and it opens in Normal. Few people will use Advanced, but it should have tools and dashboards for professionals. Add a page for traffic with total requests, requests per minute, the failure rate and data transfer, with charts. Consider a page for performance, or using what is there already. The scope of the thesis stays the same: pages may show the stored data in new ways, and a little more data is fine.

[ADR 0034](../wiki/decisions/0034-two-views-of-the-same-data.md) says how the two views work.
