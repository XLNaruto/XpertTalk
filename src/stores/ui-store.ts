// Small global UI flags shared across components (modals, create-group panel, sidebar search).
import { create } from 'zustand';

interface UIStore {
  /** Generic modal open flag. */
  isModalOpen: boolean;
  /** Whether the "create group" panel is shown. */
  createGroupShow: boolean;
  /** One-shot signal: chat-area sets it, chat-sidebar closes its search and resets it. */
  closeSearchOnMsg: boolean;

  // Plain setters
  setIsModalOpen: (val: boolean) => void;
  setCreateGroupShow: (val: boolean) => void;
  setCloseSearchOnMsg: (val: boolean) => void;
  // Convenience open/close shortcuts for the flags above
  openModal: () => void;
  closeModal: () => void;
  handleCreateGroupShow: () => void;
  handleCreateGroupClose: () => void;
}

/** Global UI flags store. */
export const useUIStore = create<UIStore>((set) => ({
  isModalOpen: false,
  createGroupShow: false,
  closeSearchOnMsg: false,

  setIsModalOpen: (val) => set({ isModalOpen: val }),
  setCreateGroupShow: (val) => set({ createGroupShow: val }),
  setCloseSearchOnMsg: (val) => set({ closeSearchOnMsg: val }),
  openModal: () => set({ isModalOpen: true }),
  closeModal: () => set({ isModalOpen: false }),
  handleCreateGroupShow: () => set({ createGroupShow: true }),
  handleCreateGroupClose: () => set({ createGroupShow: false }),
}));
