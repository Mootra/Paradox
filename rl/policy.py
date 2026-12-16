import math
import torch
from torch import nn
import torch.nn.functional as F

H=128
SEQ=32

def masked_set(x,first,second):
    mask=x[...,:1]
    y=F.silu(second(F.silu(first(x))))*mask
    return torch.cat([y.amax(-2),y.sum(-2)/mask.sum(-2).clamp_min(1)],-1)

class Actor(nn.Module):
    def __init__(self):
        super().__init__()
        self.e1=nn.Linear(20,32)
        self.e2=nn.Linear(32,32)
        self.b1=nn.Linear(14,32)
        self.b2=nn.Linear(32,32)
        self.enc=nn.Linear(192,256)
        self.norm=nn.LayerNorm(256)
        self.res=nn.Linear(256,256)
        self.wx=nn.Linear(256,3*H)
        self.wh=nn.Linear(H,3*H)
        self.mix=nn.Linear(256+H,128)
        self.head=nn.Linear(128,5)
        with torch.no_grad():
            self.head.weight.mul_(.06)
            self.head.bias.copy_(torch.tensor([0.,0.,-1.,0.,0.]))
            self.wx.bias[H:H*2].fill_(1.)
    def encode(self,x):
        e=masked_set(x[...,64:144].reshape(*x.shape[:-1],4,20),self.e1,self.e2)
        b=masked_set(x[...,144:256].reshape(*x.shape[:-1],8,14),self.b1,self.b2)
        trunk=F.silu(self.norm(self.enc(torch.cat((x[...,:64],e,b),-1))))
        return trunk+F.silu(self.res(trunk))
    def recurrent(self,wx,h):
        r,z,n=wx.chunk(3,-1)
        a,b,c=self.wh(h).float().chunk(3,-1)
        nxt=torch.tanh(n+torch.sigmoid(r+a)*c)
        return nxt+(h-nxt)*torch.sigmoid(z+b)
    def action(self,x,h):
        raw=self.head(F.silu(self.mix(torch.cat([x,h],-1)))).float()
        return torch.cat([2.4*torch.tanh(raw[...,:2]/2.4),raw[...,2:3].clamp(-8,8),
                          -.75+.86*torch.tanh(raw[...,3:])],-1)
    def forward(self,x,h):
        z=self.encode(x)
        h=self.recurrent(self.wx(z).float(),h)
        return self.action(z,h),h
    def sequence(self,x,h,live):
        z=self.encode(x)
        u=self.wx(z).float()
        states=[]
        for j in range(x.shape[0]):
            h=self.recurrent(u[j],h*live[j,:,None])
            states.append(h)
        states=torch.stack(states)
        return self.action(z,states),states

class Brain(nn.Module):
    def __init__(self):
        super().__init__()
        self.actor=Actor()
        self.critic=nn.Sequential(nn.Linear(320+H,640),nn.LayerNorm(640),nn.SiLU(),
                         nn.Linear(640,640),nn.SiLU(),nn.Linear(640,384),nn.SiLU(),nn.Linear(384,1))
        self.predict=nn.Sequential(nn.Linear(H,96),nn.SiLU(),nn.Linear(96,6))
    def value(self,x,h):
        return self.critic(torch.cat((x,h.detach()),-1)).squeeze(-1).float()

def draw(p,ready,noise,uniform):
    uv=p[...,:2]+p[...,3:].exp()*noise
    shoot=(uniform<torch.sigmoid(p[...,2])).float()*ready
    action=torch.cat([uv,shoot[...,None]],-1)
    return action,torch.cat([torch.tanh(uv),shoot[...,None]],-1)

def logprob(p,action,ready):
    # Ratio on the sampled latent actions. The identical tanh Jacobian cancels.
    ls=p[...,3:]
    diff=(action[...,:2]-p[...,:2])*torch.exp(-ls)
    move=-.5*diff.square().sum(-1)-ls.sum(-1)-math.log(2*math.pi)
    l=p[...,2]
    fire=action[...,2]*l-F.softplus(l)
    ent=ls.sum(-1)+math.log(2*math.pi*math.e)+ready*(F.softplus(l)-l*torch.sigmoid(l))
    return move+ready*fire,ent

def objectives(net,x,h,live,action,old_lp,advantage,returns,weights,aux,aux_mask,ent_cost):
    policy,hidden=net.actor.sequence(x,h,live)
    value=net.value(x,hidden)
    lp,entropy=logprob(policy,action,x[...,16])
    ratio=torch.exp((lp-old_lp).clamp(-12,12))
    pg=torch.maximum(-advantage*ratio,-advantage*ratio.clamp(.82,1.18))
    vf=(value-returns).square()
    pred=net.predict(hidden).float()
    movement=(pred[...,:4]-aux[...,:4]).square()
    flags=F.binary_cross_entropy_with_logits(pred[...,4:],aux[...,4:],reduction='none')
    assist=(torch.cat([movement,flags],-1)*aux_mask).mean(-1)
    def avg(v):
        return (v*weights).sum()/weights.sum().clamp_min(1)
    kl=avg((ratio-1)-(lp-old_lp))
    loss=avg(pg+.5*vf-ent_cost*entropy+.12*assist)
    return loss,torch.stack([avg(pg),avg(vf),avg(entropy),avg(assist),kl,avg((abs(ratio-1)>.18).float())]).detach()
