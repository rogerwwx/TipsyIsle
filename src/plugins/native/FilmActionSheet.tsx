import { useState } from 'react';
import { AnchoredDialog } from '../../shell/AnchoredDialog';
import { Icon,type IconName } from '../../shell/Icon';
import { saveExport } from '../../core/platform-files';
import { errorMessage } from './catalog';
import { loadMedia,mediaIdentity } from './media';
import { openPluginMessageCommand } from './PluginCommands';
import { studioSlot } from './studio-slot';
import { canDeleteFilm,currentMediaTake,dispatchMediaAction,type MediaProjection } from './reply-media';

export function FilmActionSheet({slot,onClose,onZoom}:{slot:MediaProjection;onClose():void;onZoom():void}){
    const [pending,setPending]=useState(false),[error,setError]=useState('');
    const {item,plugin}=slot,take=currentMediaTake(item);
    const run=async(action:()=>unknown)=>{if(pending)return;setPending(true);try{await action();onClose();}catch(error){setError(errorMessage(error));}finally{setPending(false);}};
    const command=(id:string)=>openPluginMessageCommand(plugin.manifest.id,id,slot.node,take?{id:take.id,slotId:item.slotId}:undefined);
    const button=(label:string,icon:IconName,action:()=>unknown,disabled=false)=><button key={label} type="button" disabled={pending||disabled} onClick={event=>{event.stopPropagation();void run(action);}}><Icon name={icon} strokeWidth={1.5}/>{label}</button>;
    const extra=(action:NonNullable<typeof item.actions>[number])=>action.kind==='command' && action.commandId?command(action.commandId):dispatchMediaAction(slot,'custom',action.id);
    const actions=item.actions??[];
    const studio=studioSlot(plugin.manifest)!,secondary=[studio.binding,studio.prompt];
    return <AnchoredDialog surface="sheet" anchor={document.body} className="ls-sheet ls-silver" title="胶片操作" onClose={onClose}><code>35MM / FLOOR #{slot.node.floor} · TAKE {(item.activeTake??0)+1}</code>
        <div className="ls-primary">{button('放大','focus',onZoom,!take)}{button('换一镜','refresh',()=>dispatchMediaAction(slot,'reroll'))}{button('精修','settings',()=>command(item.commandId!),!item.commandId)}{button('保存','download',async()=>{const {blob,handle}=await loadMedia(mediaIdentity(plugin),take!.id);await saveExport(blob,handle.name || `frame.${blob.type.split('/')[1]}`);},!take)}</div>
        <div className="ls-secondary">{secondary.map((id,index)=>{const act=actions.find(action=>action.commandId===id);return button(index?'查看提示词':'外观锚定',index?'book':'user',()=>extra(act!),!act);})}{button(item.presentation==='bookmark'?'展开插图':'收为书签','bookmark',()=>dispatchMediaAction(slot,'bookmark'),!take)}{button('设为舞台','panel',()=>dispatchMediaAction(slot,'stage'),!take || !plugin.grants.includes('ui.stage'))}</div>
        {(item.takes?.length??0)>1 && <div className="ls-subnav">{button('上一 Take','history',()=>dispatchMediaAction(slot,'previous'))}<code>TAKE {(item.activeTake??0)+1} / {item.takes!.length}</code>{button('下一 Take','arrow',()=>dispatchMediaAction(slot,'next'))}</div>}
        {actions.filter(act=>!secondary.includes(act.commandId??'')).map(act=>button(act.label,'plus',()=>extra(act)))}
        {error && <p role="alert">{error}</p>}{canDeleteFilm(plugin,item) && <div className="ls-danger">{button('删除此图','trash',()=>dispatchMediaAction(slot,'delete'))}</div>}
    </AnchoredDialog>;
}
