import React,{useState} from 'react';
import {AccountPlan} from './Office';
import Deals from './Deals';

export default function SharedAccount({company,contacts,email}){
  const [epoch,refresh]=useState(0);
  const [editing,setEditing]=useState(false);
  return <section className="mb-6" aria-label="Shared CRM">
    <div className="mb-3 flex flex-wrap gap-3 items-center justify-between">
      <div>
        <h2 className="font-semibold text-lg">Shared CRM</h2>
        <p className="text-sm text-slate-600">Demo · Use synthetic details only. Refresh to see edits from other staff.</p>
      </div>
      <button type="button" className="text-sm font-medium px-3 py-2 rounded-lg border bg-white"
        onClick={()=>{
          if(editing&&!window.confirm('Discard unsaved changes and reload both panels?'))return;
          setEditing(false);refresh(v=>v+1);
        }}>Refresh CRM</button>
    </div>
    <div key={epoch} onChangeCapture={()=>setEditing(true)}>
      <AccountPlan company={company} contacts={contacts} email={email}/>
      <Deals company={company} contacts={contacts} email={email}/>
    </div>
  </section>;
}
