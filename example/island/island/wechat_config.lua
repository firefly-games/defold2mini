-- Only public client configuration belongs here. Blank entries disable the corresponding UI.
return {
    share = true, timeline = true, recommend = true,
    analytics = false, preload = false,
    banner_unit = "", custom_unit = "",
    interval = 120, -- minimum seconds between display ads or recommendation prompts
    title = "捏一座岛，造一片自己的海",
    image_url = "",        -- optional share card artwork
    club_openlink = "",    -- Game Club page for the current release channel
    customer_service = false, -- enable the Mini Game customer service channel
    customer_corp_id = "",
    customer_url = "",
    subscription_id = "",  -- consent only, sending requires a server
    rewarded_unit = "",    -- one optional gold photo frame
    interstitial_unit = "", -- at most once after taking a photo and leaving the camera
}
