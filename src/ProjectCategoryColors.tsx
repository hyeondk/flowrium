import {createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode} from 'react';
import type {ProjectCategoryColor} from '../shared/portfolio';
import {projectCategoryTone} from '../shared/project-details';
import {categoryColor, categoryInk, categoryKey} from '../electron/mobile/project-color.js';

const empty: ProjectCategoryColor[] = [];
const theme = createContext<{colors:ProjectCategoryColor[];save(name:string,hex:string|null):Promise<void>}>({
  colors:empty,save:async()=>{},
});

export function ProjectCategoryColors({children}:{children:ReactNode}) {
  const [colors,setColors]=useState(empty);
  const writeRevision=useRef(0);
  useEffect(()=>{
    let live=true;
    void window.flowrium?.portfolioAction({action:'read'}).then(value=>{
      if(live&&!writeRevision.current)setColors(value.categoryColors ?? empty);
    }).catch(()=>{});
    return ()=>{live=false};
  },[]);
  async function save(name:string,hex:string|null) {
    if(!window.flowrium) return;
    const revision=++writeRevision.current;
    const value=await window.flowrium.portfolioAction({action:'categoryColor',name:categoryKey(name),hex});
    if(revision===writeRevision.current)setColors(value.categoryColors ?? empty);
  }
  return <theme.Provider value={{colors,save}}>{children}</theme.Provider>;
}

export function useCategoryColors() {return useContext(theme);}

export function categoryAppearance(category:string|undefined,colors:ProjectCategoryColor[]) {
  const key=categoryKey(category);
  const assigned=colors.find(row=>row.name===key)?.hex;
  const hex=categoryColor(key,assigned);
  if(!hex)return {'data-project-category':projectCategoryTone(key)};
  return {
    'data-project-category':assigned?'custom':'automatic',
    style:{'--project-category-fill':hex,'--project-category-ink':categoryInk(hex)} as CSSProperties,
  };
}
