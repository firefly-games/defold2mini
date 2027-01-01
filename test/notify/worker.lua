local sdk = require "minigame.sdk"
local wx = require "minigame.wechat"
local M = {live={}, gone=0, serial=0, tickets={}, deferred={}, replayed=0, trapped=0}
local director = "main:/director#driver"

function M.mark(text)
    assert(sdk.command("sc.mark",{text=text}),"mark")
end
function M.check(ok,why)
    if not ok then
        M.mark("FAIL "..why)
        error(why)
    end
    return ok
end
local check=M.check

local function tell(self,tag)
    msg.post(director,tag,{who=self.who,gen=self.gen,seq=self.seq or 0})
end

function M.init(self,kind,paint)
    local path = msg.url().path
    local obj=path==hash("/root") and "root" or (path==hash("/one") and "one" or "two")
    self.who=obj.."_"..kind
    self.root=obj=="root"
    self.home=msg.url()
    self.paint=paint
    M.serial=M.serial+1
    self.gen=M.serial
    check(not M.live[self.who],"duplicate "..self.who)
    M.live[self.who]=self.gen
    tell(self,"born")
end

local function identity(self,owner,gen)
    check(self==owner and self.gen==gen and M.live[self.who]==gen and msg.url()==self.home,"wrong owner "..self.who)
    self.paint(self)
end
local function result(self,owner,data,err,gen,kind,n)
    identity(self,owner,gen)
    check(not err and data.who==self.who and data.gen==gen and data.seq==self.seq and data.kind==kind and data.n==n,
        "misroute "..self.who.." "..kind)
    if kind=="hold" then
        check(self.root and not self.after,"retired or duplicate hold")
        self.after=true
        tell(self,"after")
    elseif kind=="reply" then
        check(n==2-self.replies,"reverse order "..self.who)
        self.replies=self.replies+1
    else
        check(n==self.events+1 and self.replies==2,"stream order "..self.who)
        self.events=n
        if n==4 then tell(self,"received") end
    end
end

local function begin(self,seq)
    local gen=self.gen
    self.seq=seq
    self.replies,self.events,self.after=0,0,false
    if not self.sub then
        self.sub=assert(sdk.subscribe(self,"sc.stream",{who=self.who,gen=gen},function(owner,data,err)
            result(self,owner,data,err,gen,"stream",self.events+1)
        end))
    end
    local args={who=self.who,gen=gen,seq=seq}
    self.hold=assert(sdk.request(self,"sc.hold",args,function(owner,data,err)
        result(self,owner,data,err,gen,"hold",0)
    end))
    M.tickets[self.who]=self.hold
    for k=1,2 do
        local n=k
        local req={who=self.who,gen=gen,seq=seq,n=n}
        assert(sdk.request(self,"sc.reply",req,function(owner,data,err)
            result(self,owner,data,err,gen,"reply",n)
        end))
    end
    tell(self,"armed")
end
function M.route(self,id,data,sender)
    if id==hash("session") then
        local gen=self.gen
        assert(wx.check_session(self,{},function(owner,value,e)
            identity(self,owner,gen)
            M.mark("session "..self.who.." "..(e and e.code or "success"))
            tell(self,"checked")
        end))
    elseif id==hash("begin") then
        begin(self,data.seq)
        if not self.root and data.seq>=3 then
            -- Simulate a delayed application handoff of a real Defold message.
            local key=(data.seq-2)..self.who
            local old=M.deferred[key]
            check(old and old.home==msg.url() and old.gen~=self.gen,"URL reuse")
            check(sdk.on_message(self,old.id,old.data,old.sender),"stale ticket handling")
            M.deferred[key]=nil
            M.replayed=M.replayed+1
        end
    elseif id==hash("hold_ticket") then
        check(not self.root and not self.waiting,"trap")
        self.waiting=true
        assert(sdk.request(self,"sc.ticket",{who=self.who,seq=self.seq,gen=self.gen},function()
            M.mark("FAIL delayed ticket entered retired callback")
        end))
    elseif self.waiting and id==hash("minigame_ready") then
        self.waiting=false
        check(type(data.ticket)=="number" and sender==msg.url("main:/pump#pump"),"ticket source")
        M.deferred[self.seq..self.who]={id=id,data=data,sender=sender,gen=self.gen,home=msg.url()}
        M.trapped=M.trapped+1
        tell(self,"trapped")
    elseif id==hash("foreign") then
        local ok,err=sdk.stop(self,M.tickets["one_gui"])
        check(not ok and err and err.code=="FORBIDDEN","foreign stop permitted")
        tell(self,"denied")
    elseif id==hash("finish") then
        check(self.root and self.after and self.events==4,"finish")
        sdk.detach(self)
        tell(self,"finished")
    else
        check(sdk.on_message(self,id,data,sender),"unhandled "..self.who)
    end
end
function M.final(self)
    sdk.detach(self)
    M.live[self.who]=nil
    if not self.root then
        check(self.events==4 and self.replies==2 and not self.after,"final "..self.who)
        M.gone=M.gone+1
    end
end
return M
