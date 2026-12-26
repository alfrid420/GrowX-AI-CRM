# GrowX AI CRM — Assessment Submission

**Live demo (hosted, try it):** https://growx-ai-crm.onrender.com
Note: free hosting may take ~30-50 seconds to wake up on first open. Green header = Groq (llama-3.3-70b-versatile) active.

**Demo recording (4 min 55 sec, watch online):** https://drive.google.com/file/d/1aSeR7Xv5tL297dKedV-8S4SkzNJzvCpw/view?usp=drivesdk

## 10 test requests to try
1. Which deals are stuck with no follow-up?
2. Create a lead for Ravi Kumar from ABC Motors, phone 9876543210
3. Move the ABC Motors deal to negotiation
4. Show my pipeline summary
5. Delete the duplicate lead L-102 (reply "no" first — it cancels; ask again and reply "yes")
6. Restore L-102 from the Bin
7. Add a new lead (give no company — the agent asks a clarification instead of guessing)
8. Show Priya's deals (as Arjun — blocked with ACCESS_DENIED)
9. Delete deal D-203 (as Arjun — blocked, it belongs to Priya)
10. Switch to CEO and ask: show all deals across the team

## Failure note
One failure I found: when two leads share a similar company name, the agent can pick the wrong record for update/delete. I reduced this by always showing a preview and waiting for "yes" before deleting, but a proper fix is asking the user to choose when multiple records match. Also, data is stored in a JSON file, so it resets when the free server restarts — in production I would move to PostgreSQL, and replace the demo role-switcher with real login (JWT).

## How it works, in one line
Groq only understands the user's sentence and returns a JSON intent; my code checks role access, confirmation and clarification rules, and only then reads or changes records. CRM data is never sent to the LLM.
